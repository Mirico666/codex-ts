import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ApiError,
  process_responses_event,
  process_sse,
  type ResponseEvent,
} from "../src/index";

function stream_from_chunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<ResponseEvent[]> {
  const events: ResponseEvent[] = [];
  for await (const event of process_sse(stream)) {
    events.push(event);
  }
  return events;
}

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

test("process_sse 解析完整事件序列，并能跨 chunk 拼接", async () => {
  const body =
    sse("response.created", { type: "response.created", response: { id: "resp_1" } }) +
    sse("response.output_text.delta", { type: "response.output_text.delta", delta: "Hel" }) +
    sse("response.output_text.delta", { type: "response.output_text.delta", delta: "lo" }) +
    sse("response.output_item.done", {
      type: "response.output_item.done",
      item: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "Hello" }],
      },
    }) +
    sse("response.completed", {
      type: "response.completed",
      response: {
        id: "resp_1",
        usage: {
          input_tokens: 10,
          input_tokens_details: { cached_tokens: 2 },
          output_tokens: 5,
          output_tokens_details: { reasoning_tokens: 3 },
          total_tokens: 15,
        },
      },
    });

  // 故意切成 7 字节的小块，覆盖事件块被拆到多个 chunk 的边界情况。
  const chars = Array.from(body);
  const chunks: string[] = [];
  for (let i = 0; i < chars.length; i += 7) {
    chunks.push(chars.slice(i, i + 7).join(""));
  }

  const events = await collect(stream_from_chunks(chunks));
  assert.deepEqual(
    events.map((event) => event.type),
    ["created", "output_text_delta", "output_text_delta", "output_item_done", "completed"],
  );

  const deltas = events
    .filter((event): event is Extract<ResponseEvent, { type: "output_text_delta" }> => event.type === "output_text_delta")
    .map((event) => event.delta);
  assert.equal(deltas.join(""), "Hello");

  const completed = events.find(
    (event): event is Extract<ResponseEvent, { type: "completed" }> => event.type === "completed",
  );
  assert.equal(completed?.response_id, "resp_1");
  assert.deepEqual(completed?.token_usage, {
    input_tokens: 10,
    cached_input_tokens: 2,
    output_tokens: 5,
    reasoning_output_tokens: 3,
    total_tokens: 15,
  });
});

test("process_sse 在缺少 response.completed 时抛出流错误", async () => {
  const body = sse("response.output_text.delta", { type: "response.output_text.delta", delta: "hi" });
  await assert.rejects(
    async () => {
      await collect(stream_from_chunks([body]));
    },
    (err: unknown) =>
      err instanceof ApiError && err.kind === "stream" && err.message.includes("stream closed before response.completed"),
  );
});

test("process_responses_event 将 error / failed 事件转为 ApiError", () => {
  assert.throws(
    () => process_responses_event({ type: "error", error: { message: "boom" } }),
    (err: unknown) => err instanceof ApiError && err.message === "boom",
  );
  assert.throws(
    () =>
      process_responses_event({
        type: "response.failed",
        response: { error: { message: "quota exceeded" } },
      }),
    /quota exceeded/,
  );
});

test("process_responses_event 对阶段一未消费的事件返回 null", () => {
  assert.equal(
    process_responses_event({ type: "response.output_item.added", item: { type: "message" } }),
    null,
  );
});
