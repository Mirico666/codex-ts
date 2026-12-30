// 对应 codex-rs/core/src/tools/parallel.rs（阶段二简化）。
//
// 原项目 ToolCallRuntime 管理同一响应内多个工具调用的并发执行、取消令牌与
// 生命周期事件（tool call begin/end）。阶段二简化为：把同一轮模型响应中的
// 多个 function_call 并发执行，并按输入顺序返回结果，保证回填顺序稳定。

import type { Session } from "../session/session";
import type { TurnContext } from "../session/turn_context";
import type { ToolOutput } from "./context";
import type { ToolRouter } from "./router";

/** 一次模型响应中的 function_call 摘要。 */
export interface ToolCallRequest {
  call_id: string;
  name: string;
  arguments: string;
}

export interface ToolCallResult {
  call_id: string;
  output: ToolOutput;
}

export class ToolCallRuntime {
  constructor(private readonly router: ToolRouter) {}

  /**
   * 并发调度本响应内的全部 tool call。
   * 每个调用通过 ToolRouter.dispatch_tool_call 执行；Promise.all 保持结果顺序。
   */
  async dispatch_all(
    calls: ToolCallRequest[],
    session: Session,
    turn_context: TurnContext,
  ): Promise<ToolCallResult[]> {
    const tasks = calls.map(async (call): Promise<ToolCallResult> => {
      const output = await this.router.dispatch_tool_call({
        session,
        turn_context,
        call_id: call.call_id,
        tool_name: call.name,
        payload: { type: "function", arguments: call.arguments },
      });
      return { call_id: call.call_id, output };
    });
    return await Promise.all(tasks);
  }
}
