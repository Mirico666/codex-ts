// 对应 codex-rs/core/src/client_common.rs
// 阶段一只保留 Prompt 与 BaseInstructions。

import type { ResponseItem } from "@codex-ts/protocol";

/** 对应 client_common.rs 的 BaseInstructions（原结构还带 provenance 字段，阶段一省略）。 */
export interface BaseInstructions {
  text: string;
}

/** 对应 client_common.rs 的 Prompt（阶段一子集）。 */
export interface Prompt {
  /** 对话历史输入项（不含基础指令，基础指令由 build_responses_request 拼到最前）。 */
  input: ResponseItem[];
  /** 暴露给模型的工具列表；阶段一为空数组。 */
  tools: unknown[];
  /** 是否允许模型并行发起多个工具调用；阶段一恒为 true。 */
  parallel_tool_calls: boolean;
  base_instructions: BaseInstructions;
}
