// 对应 codex-rs/codex-api/src/common.rs
// 阶段二加入工具规格（ResponsesApiTool），请求体随 prompt.tools 发送工具定义。

import type { ResponseItem, TokenUsage } from "@codex-ts/protocol";

/** 对应 common.rs 的 Reasoning 参数（effort/summary）。 */
export interface Reasoning {
  effort?: string;
  summary?: string;
}

/**
 * 对应 codex-rs/tools/src/responses_api.rs 的 ResponsesApiTool。
 * Responses API 的 function 工具形态：{ type: "function", name, description, strict, parameters }。
 */
export interface ResponsesApiTool {
  type: "function";
  name: string;
  description: string;
  strict: boolean;
  /** JSON Schema 对象（properties / required / additionalProperties）。 */
  parameters: Record<string, unknown>;
}

/**
 * 对应 common.rs 的 ResponsesApiRequest。
 * 字段顺序与原结构体一致（原注释说明网关会增量读取请求体，因此路由字段在前）。
 */
export interface ResponsesApiRequest {
  model: string;
  stream: true;
  input: ResponseItem[];
  tools?: ResponsesApiTool[];
  tool_choice: string;
  parallel_tool_calls: boolean;
  reasoning: Reasoning | null;
  store: boolean;
  include: string[];
}

/**
 * 对应 common.rs 的 ResponseEvent（阶段二子集）。
 * Rust 变体 Created / OutputItemDone / OutputTextDelta / Completed
 * 在 TS 中映射为 snake_case 的 `type` 判别字段。
 * 工具调用同样通过 output_item_done 下发（item.type = "function_call"）。
 */
export type ResponseEvent =
  | { type: "created"; response_id: string | null }
  | { type: "output_item_done"; item: ResponseItem }
  | { type: "output_text_delta"; delta: string }
  | { type: "completed"; response_id: string; token_usage: TokenUsage | null };
