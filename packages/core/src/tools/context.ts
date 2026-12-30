// 对应 codex-rs/core/src/tools/context.rs（阶段二子集）。
//
// 原项目的 ToolInvocation / ToolPayload / ToolOutput 结构较复杂（携带
// step_context、cancellation_token、diff tracker、environments 等）。
// 阶段二只保留一次工具调用真正需要的字段，名称保持一致。

import type { Session } from "../session/session";
import type { TurnContext } from "../session/turn_context";

/** 对应 context.rs 的 ToolPayload（阶段二只有 function 形态）。 */
export type ToolPayload = { type: "function"; arguments: string };

/** 对应 context.rs 的 ToolInvocation（阶段二子集）。 */
export interface ToolInvocation {
  session: Session;
  turn_context: TurnContext;
  /** 关联模型 function_call 的 call_id。 */
  call_id: string;
  tool_name: string;
  payload: ToolPayload;
}

/**
 * 对应 context.rs 的 ToolOutput / protocol 的 FunctionCallOutputPayload（简化）。
 * body 会作为 function_call_output.output 回填给模型；success 为内部元数据。
 */
export interface ToolOutput {
  body: string;
  success: boolean;
}

/**
 * 对应 function_tool.rs 的 FunctionCallError：
 * 工具参数错误/执行失败时，把错误文本作为工具输出返回给模型，而不是中断 turn。
 */
export class FunctionCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FunctionCallError";
  }
}

/**
 * 对应 handlers/mod.rs 的 parse_arguments（原项目放在 handlers 模块）。
 * TS 侧为避免 handlers 与 index 之间的模块循环依赖，放在 context.ts。
 */
export function parse_arguments<T>(arguments_text: string): T {
  try {
    return JSON.parse(arguments_text) as T;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new FunctionCallError(`failed to parse function arguments: ${message}`);
  }
}
