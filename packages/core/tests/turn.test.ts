import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { start_mock_server } from "../../../scripts/mock-responses-server.ts";
import {
  ThreadManager,
  type CodexThread,
  type Config,
} from "../src/index";
import type { Event } from "@codex-ts/protocol";

function make_config(base_url: string): Config {
  return {
    codex_home: "/nonexistent-codex-home",
    cwd: process.cwd(),
    model: "gpt-6.3-astra",
    model_provider_id: "local",
    model_providers: { local: { base_url, wire_api: "responses" } },
    base_instructions: null,
    approval_policy: "on-request",
  };
}

async function collect_until_turn_complete(thread: CodexThread): Promise<Event[]> {
  const events: Event[] = [];
  for (;;) {
    const event = await thread.next_event();
    if (event === null) {
      break;
    }
    events.push(event);
    if (event.msg.type === "turn_complete") {
      break;
    }
  }
  return events;
}

interface CapturedRequest {
  model: string;
  stream: boolean;
  store: boolean;
  tool_choice: string;
  parallel_tool_calls: boolean;
  include: string[];
  reasoning?: { effort?: string };
  tools?: unknown;
  input: Array<{
    type: string;
    role?: string;
    content?: Array<{ type: string; text?: string }>;
  }>;
}

test("单轮链路：Session -> Turn -> ModelClient(SSE) -> 事件流与历史", async (t) => {
  const server = await start_mock_server({ response_text: () => "Hello from mock!" });
  t.after(() => server.close());

  const thread = await ThreadManager.new(make_config(`${server.url}/v1`)).start_thread();
  await thread.submit_turn_input([{ type: "text", text: "hi" }]);
  const events = await collect_until_turn_complete(thread);

  assert.deepEqual(
    events.map((event) => event.msg.type),
    [
      "session_configured",
      "turn_started",
      "agent_message_content_delta",
      "agent_message_content_delta",
      "agent_message_content_delta",
      "agent_message_content_delta",
      "agent_message",
      "token_count",
      "turn_complete",
    ],
  );

  const deltas = events
    .map((event) => event.msg)
    .filter((msg) => msg.type === "agent_message_content_delta")
    .map((msg) => msg.delta);
  assert.equal(deltas.join(""), "Hello from mock!");

  const turn_complete = events.at(-1)?.msg;
  assert.equal(turn_complete?.type, "turn_complete");
  if (turn_complete?.type === "turn_complete") {
    assert.equal(turn_complete.last_agent_message, "Hello from mock!");
    assert.equal(turn_complete.error, undefined);
  }

  const token_count = events.find((event) => event.msg.type === "token_count")?.msg;
  if (token_count?.type === "token_count") {
    assert.equal(token_count.info?.last_token_usage.total_tokens, 20);
    assert.equal(token_count.info?.total_token_usage.total_tokens, 20);
    assert.equal(token_count.info?.model_context_window, 272000);
  }

  // 校验发给 Responses API 的请求内容。
  const request = server.requests[0] as CapturedRequest;
  assert.equal(request.model, "gpt-6.3-astra");
  assert.equal(request.stream, true);
  assert.equal(request.store, false);
  assert.equal(request.tool_choice, "auto");
  assert.equal(request.parallel_tool_calls, true);
  assert.deepEqual(request.include, ["reasoning.encrypted_content"]);
  assert.equal(request.reasoning?.effort, "low");
  // 阶段二：请求会携带两个内置工具规格（exec_command / apply_patch）。
  const tool_names = (request.tools as Array<{ name: string }>).map((tool) => tool.name);
  assert.deepEqual(tool_names, ["exec_command", "apply_patch"]);
  assert.equal(request.input[0]?.role, "developer");
  assert.match(request.input[0]?.content?.[0]?.text ?? "", /You are Codex/);
  assert.deepEqual(request.input[1], {
    type: "message",
    role: "user",
    content: [{ type: "input_text", text: "hi" }],
  });

  await thread.shutdown_and_wait();
  assert.equal(await thread.next_event(), null);
});

test("多轮对话：历史累积并回传给下一次请求", async (t) => {
  let count = 0;
  const server = await start_mock_server({ response_text: () => `reply-${++count}` });
  t.after(() => server.close());

  const thread = await ThreadManager.new(make_config(`${server.url}/v1`)).start_thread();

  await thread.submit_turn_input([{ type: "text", text: "first" }]);
  const first_events = await collect_until_turn_complete(thread);
  const first_complete = first_events.at(-1)?.msg;
  if (first_complete?.type === "turn_complete") {
    assert.equal(first_complete.last_agent_message, "reply-1");
  }

  await thread.submit_turn_input([{ type: "text", text: "second" }]);
  const second_events = await collect_until_turn_complete(thread);
  const second_complete = second_events.at(-1)?.msg;
  if (second_complete?.type === "turn_complete") {
    assert.equal(second_complete.last_agent_message, "reply-2");
  }

  assert.equal(server.requests.length, 2);
  const second_request = server.requests[1] as CapturedRequest;
  assert.deepEqual(second_request.input, [
    {
      type: "message",
      role: "developer",
      content: [{ type: "input_text", text: second_request.input[0]?.content?.[0]?.text }],
    },
    { type: "message", role: "user", content: [{ type: "input_text", text: "first" }] },
    {
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: "reply-1", annotations: [] }],
      id: "msg_mock_1",
    },
    { type: "message", role: "user", content: [{ type: "input_text", text: "second" }] },
  ]);

  const token_count = second_events.find((event) => event.msg.type === "token_count")?.msg;
  if (token_count?.type === "token_count") {
    assert.equal(token_count.info?.total_token_usage.total_tokens, 40);
  }

  await thread.shutdown_and_wait();
});

test("HTTP 错误：error 事件 + 失败的 TurnComplete", async (t) => {
  const failing = http.createServer((_req, res) => {
    res.writeHead(500, { "Content-Type": "text/plain" });
    res.end("server exploded");
  });
  await new Promise<void>((resolve) => failing.listen(0, "127.0.0.1", () => resolve()));
  const { port } = failing.address() as AddressInfo;
  t.after(
    () =>
      new Promise<void>((resolve) => {
        failing.closeAllConnections();
        failing.close(() => resolve());
      }),
  );

  const thread = await ThreadManager.new(make_config(`http://127.0.0.1:${port}/v1`)).start_thread();
  await thread.submit_turn_input([{ type: "text", text: "hi" }]);
  const events = await collect_until_turn_complete(thread);

  assert.deepEqual(
    events.map((event) => event.msg.type),
    ["session_configured", "turn_started", "error", "turn_complete"],
  );

  const error = events.find((event) => event.msg.type === "error")?.msg;
  assert.equal(error?.type, "error");
  if (error?.type === "error") {
    assert.match(error.message, /unexpected status 500/);
    assert.match(error.message, /server exploded/);
  }

  const complete = events.at(-1)?.msg;
  if (complete?.type === "turn_complete") {
    assert.equal(complete.last_agent_message, null);
    assert.match(complete.error?.message ?? "", /unexpected status 500/);
  }

  await thread.shutdown_and_wait();
});
