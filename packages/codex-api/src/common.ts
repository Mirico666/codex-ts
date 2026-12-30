// 对应 codex-rs/codex-api/src/common.rs
// 阶段一只保留 Responses API 请求结构与阶段一用到的事件子集。

import type { ResponseItem, TokenUsage } from "@codex-ts/protocol";

/** 对应 common.rs 的 Reasoning 参数（effort/summary）。 */
export interface Reasoning {
  effort?: string;
  summary?: string;
}

/**
 * 对应 common.rs 的 ResponsesApiRequest。
 * 字段顺序与原结构体一致（原注释说明网关会增量读取请求体，因此路由字段在前）。
 * 阶段一不发送 tools（`tools` 可省略）与 client_metadata。
 */
export interface ResponsesApiRequest {
  model: string;
  stream: true;
  input: ResponseItem[];
  tools?: unknown[];
  tool_choice: string;
  parallel_tool_calls: boolean;
  reasoning: Reasoning | null;
  store: boolean;
  include: string[];
}

/**
 * 对应 common.rs 的 ResponseEvent（阶段一子集）。
 * Rust 变体 Created / OutputItemDone / OutputTextDelta / Completed
 * 在 TS 中映射为 snake_case 的 `type` 判别字段。
 */
export type ResponseEvent =
  | { type: "created"; response_id: string | null }
  | { type: "output_item_done"; item: ResponseItem }
  | { type: "output_text_delta"; delta: string }
  | { type: "completed"; response_id: string; token_usage: TokenUsage | null };
