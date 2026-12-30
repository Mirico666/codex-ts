// 对应 codex-rs/codex-api/src/sse/responses.rs
//
// 原项目通过 eventsource-stream 读取 SSE，再经 process_responses_event 映射为
// ResponseEvent，并通过 mpsc channel 发送。TS 版本使用 AsyncGenerator 表达同一条流：
//   process_sse(stream)            -> AsyncGenerator<ResponseEvent>
//   process_responses_event(event) -> ResponseEvent | null（错误抛出 ApiError）
// 事件类型与 Rust 侧一一对应，覆盖阶段一所需的 created / output_text.delta /
// output_item.done / completed 以及 error / failed。

import {
  type ResponseItem,
  type TokenUsage,
} from "@codex-ts/protocol";
import type { ResponseEvent } from "../common";
import { ApiError } from "../error";

/** 对应 responses.rs 的 ResponsesStreamEvent：SSE 的 data JSON，`type` 决定事件种类。 */
export interface ResponsesStreamEvent {
  type: string;
  response?: unknown;
  item?: unknown;
  delta?: string;
  error?: unknown;
  [key: string]: unknown;
}

/** 对应 responses.rs 的 ResponseCompleted（仅保留阶段一用到的字段）。 */
interface ResponseCompleted {
  id: string;
  usage: ResponseCompletedUsage | null;
}

interface ResponseCompletedUsage {
  input_tokens: number;
  input_tokens_details?: { cached_tokens?: number } | null;
  output_tokens: number;
  output_tokens_details?: { reasoning_tokens?: number } | null;
  total_tokens: number;
}

/** 对应 responses.rs 的 From<ResponseCompletedUsage> for TokenUsage。 */
function token_usage_from_completed_usage(usage: ResponseCompletedUsage): TokenUsage {
  return {
    input_tokens: usage.input_tokens,
    cached_input_tokens: usage.input_tokens_details?.cached_tokens ?? 0,
    output_tokens: usage.output_tokens,
    reasoning_output_tokens: usage.output_tokens_details?.reasoning_tokens ?? 0,
    total_tokens: usage.total_tokens,
  };
}

/** 对应 responses.rs 中解析 error 事件。 */
function error_message_from_event(event: ResponsesStreamEvent, fallback: string): string {
  const error = event.error as { message?: unknown } | undefined;
  if (error && typeof error.message === "string") {
    return error.message;
  }
  return fallback;
}

/** 对应 responses.rs 的 parse_failed_response（从 response.error.message 取错误）。 */
function failed_response_message(response: unknown): string {
  const error = (response as { error?: { message?: unknown } } | undefined)?.error;
  if (error && typeof error.message === "string") {
    return error.message;
  }
  return "response.failed";
}

/**
 * 对应 responses.rs 的 process_responses_event。
 * 返回 null 表示该事件对上层无意义（原项目同样会忽略未知事件）；错误事件抛出 ApiError。
 */
export function process_responses_event(event: ResponsesStreamEvent): ResponseEvent | null {
  switch (event.type) {
    case "error":
      throw ApiError.api(error_message_from_event(event, "stream error"));

    case "response.output_item.done": {
      // 原项目用 serde 反序列化 ResponseItem，失败时仅记录日志并返回 None。
      const item = event.item;
      if (!item || typeof item !== "object") {
        return null;
      }
      return { type: "output_item_done", item: item as ResponseItem };
    }

    case "response.output_text.delta": {
      if (typeof event.delta !== "string") {
        return null;
      }
      return { type: "output_text_delta", delta: event.delta };
    }

    case "response.created": {
      const response = event.response as { id?: unknown } | undefined;
      const responseId = typeof response?.id === "string" ? response.id : null;
      return { type: "created", response_id: responseId };
    }

    case "response.failed":
      throw ApiError.api(failed_response_message(event.response));

    case "response.completed":
    case "response.incomplete": {
      const interrupted = event.type === "response.incomplete";
      const response = event.response as
        | {
            id?: unknown;
            usage?: ResponseCompletedUsage | null;
            incomplete_details?: { reason?: string } | null;
          }
        | undefined;

      if (interrupted) {
        const reason = response?.incomplete_details?.reason ?? "unknown";
        if (reason === "content_filter") {
          throw ApiError.api("content filter");
        }
        if (reason !== "interrupted") {
          throw ApiError.api(`response incomplete: ${reason}`);
        }
      }

      if (!response || typeof response.id !== "string") {
        throw ApiError.stream("response.completed missing response.id");
      }

      const completed: ResponseCompleted = {
        id: response.id,
        usage: response.usage ?? null,
      };
      return {
        type: "completed",
        response_id: completed.id,
        token_usage: completed.usage
          ? token_usage_from_completed_usage(completed.usage)
          : null,
      };
    }

    default:
      return null;
  }
}

/** 对应 eventsource-stream 产出的单个 SSE 事件：event 名 + data 文本。 */
interface SseItem {
  event: string;
  data: string;
}

/**
 * 把字节流解析为 SSE 事件块。
 * SSE 规范：每个块由若干 `field: value` 行组成，空行分隔；data 可跨多行（以 \n 连接）。
 */
async function* parse_sse_items(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<SseItem> {
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName = "";
  let dataLines: string[] = [];

  const flush = (): SseItem | null => {
    if (dataLines.length === 0) {
      eventName = "";
      return null;
    }
    const item: SseItem = { event: eventName, data: dataLines.join("\n") };
    eventName = "";
    dataLines = [];
    return item;
  };

  const consume_line = (line: string): SseItem | null => {
    if (line === "") {
      return flush();
    }
    if (line.startsWith(":")) {
      return null; // 注释行
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    if (field === "event") {
      eventName = value;
    } else if (field === "data") {
      dataLines.push(value);
    }
    return null;
  };

  const reader = stream.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        let line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.endsWith("\r")) {
          line = line.slice(0, line.length - 1);
        }
        const item = consume_line(line);
        if (item) {
          yield item;
        }
        newline = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.length > 0) {
      const item = consume_line(buffer.replace(/\r$/, ""));
      if (item) {
        yield item;
      }
    }
    const tail = flush();
    if (tail) {
      yield tail;
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * 对应 responses.rs 的 process_sse：
 * 读取 SSE 流并产出 ResponseEvent；若流在收到 completed 之前结束，
 * 抛出与 Rust 相同语义的 "stream closed before response.completed"。
 */
export async function* process_sse(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<ResponseEvent> {
  let completed = false;

  for await (const sse of parse_sse_items(stream)) {
    let raw: unknown;
    try {
      raw = JSON.parse(sse.data);
    } catch {
      // 原项目对解析失败的事件记录日志后跳过。
      continue;
    }
    if (!raw || typeof raw !== "object") {
      continue;
    }
    const payload = raw as Record<string, unknown>;
    const event: ResponsesStreamEvent = {
      ...payload,
      type: typeof payload.type === "string" ? payload.type : sse.event,
    };

    const mapped = process_responses_event(event);
    if (mapped) {
      if (mapped.type === "completed") {
        completed = true;
      }
      yield mapped;
    }
  }

  if (!completed) {
    throw ApiError.stream("stream closed before response.completed");
  }
}
