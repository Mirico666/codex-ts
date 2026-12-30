import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { start_mock_server } from "../../../scripts/mock-responses-server.ts";
import { ThreadManager, type CodexThread, type Config } from "../src/index";
import type { Event, EventMsg } from "@codex-ts/protocol";

function make_config(base_url: string, overrides: Partial<Config> = {}): Config {
  return {
    codex_home: "/nonexistent-codex-home",
    cwd: process.cwd(),
    model: "gpt-6.3-astra",
    model_provider_id: "local",
    model_providers: { local: { base_url, wire_api: "responses" } },
    base_instructions: null,
    approval_policy: "on-request",
    ...overrides,
  };
}

interface CapturedItem {
  type: string;
  role?: string;
  name?: string;
  arguments?: string;
  call_id?: string;
  output?: string;
  content?: Array<{ type?: string; text?: string }>;
}

interface CapturedRequest {
  input: CapturedItem[];
  tools?: Array<{ name: string }>;
}

async function collect_events(
  thread: CodexThread,
  on_event?: (msg: EventMsg) => void | Promise<void>,
): Promise<Event[]> {
  const events: Event[] = [];
  for (;;) {
    const event = await thread.next_event();
    if (event === null) {
      break;
    }
    events.push(event);
    await on_event?.(event.msg);
    if (event.msg.type === "turn_complete") {
      break;
    }
  }
  return events;
}

function find_msg<T extends EventMsg["type"]>(
  events: Event[],
  type: T,
): Extract<EventMsg, { type: T }> | undefined {
  return events.map((event) => event.msg).find((msg): msg is Extract<EventMsg, { type: T }> => msg.type === type);
}

test("exec_command 工具循环：function_call -> 执行 -> 回填 -> 再采样", async (t) => {
  const server = await start_mock_server({
    script: [
      {
        tool_calls: [
          {
            name: "exec_command",
            arguments: JSON.stringify({ cmd: "echo hello-tool" }),
            call_id: "call_exec_1",
          },
        ],
      },
      { text: "Command finished." },
    ],
  });
  t.after(() => server.close());

  const thread = await ThreadManager.new(make_config(`${server.url}/v1`)).start_thread();
  await thread.submit_turn_input([{ type: "text", text: "run echo" }]);
  const events = await collect_events(thread);

  const begin = find_msg(events, "exec_command_begin");
  assert.ok(begin, "应发出 exec_command_begin");
  assert.equal(begin?.call_id, "call_exec_1");
  assert.match(begin?.command.at(-1) ?? "", /echo hello-tool/);

  const delta = find_msg(events, "exec_command_output_delta");
  assert.ok(delta, "应发出 exec_command_output_delta");
  assert.equal(Buffer.from(delta?.chunk ?? "", "base64").toString("utf8").includes("hello-tool"), true);

  const end = find_msg(events, "exec_command_end");
  assert.equal(end?.status, "completed");
  assert.equal(end?.exit_code, 0);
  assert.match(end?.aggregated_output ?? "", /hello-tool/);

  const complete = events.at(-1)?.msg;
  assert.equal(complete?.type, "turn_complete");
  if (complete?.type === "turn_complete") {
    assert.equal(complete.last_agent_message, "Command finished.");
    assert.equal(complete.error, undefined);
  }

  // 第二次请求应携带模型回复（function_call）与工具结果（function_call_output）。
  assert.equal(server.requests.length, 2);
  const second = server.requests[1] as CapturedRequest;
  const function_call = second.input.find((item) => item.type === "function_call");
  assert.equal(function_call?.name, "exec_command");
  assert.equal(function_call?.call_id, "call_exec_1");
  const function_call_output = second.input.find((item) => item.type === "function_call_output");
  assert.equal(function_call_output?.call_id, "call_exec_1");
  assert.match(function_call_output?.output ?? "", /hello-tool/);
  assert.match(function_call_output?.output ?? "", /Exit code: 0/);

  // 请求携带两个工具规格。
  const first = server.requests[0] as CapturedRequest;
  assert.deepEqual(
    first.tools?.map((tool) => tool.name),
    ["exec_command", "apply_patch"],
  );

  await thread.shutdown_and_wait();
});

test("apply_patch 工具循环：修改工作区文件并回填结果", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-ts-tools-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const patch = [
    "*** Begin Patch",
    "*** Add File: note.txt",
    "+created by patch",
    "*** End Patch",
  ].join("\n");

  const server = await start_mock_server({
    script: [
      {
        tool_calls: [
          {
            name: "apply_patch",
            arguments: JSON.stringify({ patch }),
            call_id: "call_patch_1",
          },
        ],
      },
      { text: "Patch applied." },
    ],
  });
  t.after(() => server.close());

  const config = make_config(`${server.url}/v1`, { cwd: dir });
  const thread = await ThreadManager.new(config).start_thread();
  await thread.submit_turn_input([{ type: "text", text: "create note.txt" }]);
  const events = await collect_events(thread);

  assert.equal(await fs.readFile(path.join(dir, "note.txt"), "utf8"), "created by patch\n");

  const complete = events.at(-1)?.msg;
  if (complete?.type === "turn_complete") {
    assert.equal(complete.last_agent_message, "Patch applied.");
  }

  const second = server.requests[1] as CapturedRequest;
  const output = second.input.find((item) => item.type === "function_call_output");
  assert.equal(output?.call_id, "call_patch_1");
  assert.match(output?.output ?? "", /Success\. Updated the following files/);
  assert.match(output?.output ?? "", /A note\.txt/);

  await thread.shutdown_and_wait();
});

test("审批 untrusted：非白名单命令触发 ExecApprovalRequest，拒绝后不执行", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-ts-approval-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const server = await start_mock_server({
    script: [
      {
        tool_calls: [
          {
            name: "exec_command",
            arguments: JSON.stringify({ cmd: "touch marker.txt" }),
            call_id: "call_deny",
          },
        ],
      },
      { text: "Handled denial." },
    ],
  });
  t.after(() => server.close());

  const config = make_config(`${server.url}/v1`, { cwd: dir, approval_policy: "untrusted" });
  const thread = await ThreadManager.new(config).start_thread();
  await thread.submit_turn_input([{ type: "text", text: "create a marker" }]);

  let approval_requested = false;
  const events = await collect_events(thread, async (msg) => {
    if (msg.type === "exec_approval_request") {
      approval_requested = true;
      assert.equal(msg.call_id, "call_deny");
      assert.equal(msg.command.at(-1), "touch marker.txt");
      // 通过 Op::ExecApproval 回复拒绝。
      await thread.submit({
        type: "exec_approval",
        id: msg.call_id,
        decision: { type: "denied", rejection: "user denied" },
      });
    }
  });

  assert.equal(approval_requested, true);
  const end = find_msg(events, "exec_command_end");
  assert.equal(end?.status, "declined");
  await assert.rejects(() => fs.stat(path.join(dir, "marker.txt")));

  const second = server.requests[1] as CapturedRequest;
  const output = second.input.find((item) => item.type === "function_call_output");
  assert.match(output?.output ?? "", /Command rejected: user denied/);

  const complete = events.at(-1)?.msg;
  if (complete?.type === "turn_complete") {
    assert.equal(complete.last_agent_message, "Handled denial.");
    assert.equal(complete.error, undefined);
  }

  await thread.shutdown_and_wait();
});

test("审批 untrusted：批准后执行；白名单只读命令免审批", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-ts-approval-ok-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const server = await start_mock_server({
    script: [
      {
        tool_calls: [
          {
            name: "exec_command",
            arguments: JSON.stringify({ cmd: "touch approved.txt" }),
            call_id: "call_approve",
          },
          {
            name: "exec_command",
            arguments: JSON.stringify({ cmd: "echo safe-command" }),
            call_id: "call_safe",
          },
        ],
      },
      { text: "Both ran." },
    ],
  });
  t.after(() => server.close());

  const config = make_config(`${server.url}/v1`, { cwd: dir, approval_policy: "untrusted" });
  const thread = await ThreadManager.new(config).start_thread();
  await thread.submit_turn_input([{ type: "text", text: "run two commands" }]);

  const approval_ids: string[] = [];
  const events = await collect_events(thread, async (msg) => {
    if (msg.type === "exec_approval_request") {
      approval_ids.push(msg.call_id);
      await thread.submit({
        type: "exec_approval",
        id: msg.call_id,
        decision: { type: "approved" },
      });
    }
  });

  // 只有 touch 需要审批；echo 命中安全白名单。
  assert.deepEqual(approval_ids, ["call_approve"]);
  assert.equal(await fs.readFile(path.join(dir, "approved.txt"), "utf8"), "");

  const ends = events
    .map((event) => event.msg)
    .filter((msg): msg is Extract<EventMsg, { type: "exec_command_end" }> => msg.type === "exec_command_end");
  assert.equal(ends.length, 2);
  for (const end of ends) {
    assert.equal(end.status, "completed", end.aggregated_output);
    assert.equal(end.exit_code, 0);
  }

  await thread.shutdown_and_wait();
});
