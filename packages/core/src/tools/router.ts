// 对应 codex-rs/core/src/tools/router.rs（阶段二简化）。
//
// 原项目 ToolRouter 持有 registry + 模型可见规格 + tool_mode + namespace 信息，
// 由 spec_plan 依据模型能力与配置构建；dispatch 前经过 PreToolUse hooks。
// 阶段二只保留：暴露工具规格 + 按名称分发工具调用 + 错误收敛为工具输出。
// 阶段二没有 hooks / code_mode / namespace，相关逻辑在后续阶段加入。

import type { ResponsesApiTool } from "@codex-ts/codex-api";
import type { ToolInvocation, ToolOutput } from "./context";
import type { ToolRegistry } from "./registry";

export class ToolRouter {
  constructor(private readonly registry: ToolRegistry) {}

  /** 对模型暴露的工具规格列表（对应 build_prompt 中的 tools 字段）。 */
  tool_specs(): ResponsesApiTool[] {
    return this.registry.tool_specs();
  }

  has(tool_name: string): boolean {
    return this.registry.get(tool_name) !== undefined;
  }

  /**
   * 对应 router.rs 中分发单个工具调用的逻辑。
   * 未知工具、参数解析失败或工具执行抛错都收敛为 success=false 的工具输出，
   * 由 turn 写回 function_call_output 交给模型自行纠正（与原项目 RespondToModel 语义一致）。
   */
  async dispatch_tool_call(invocation: ToolInvocation): Promise<ToolOutput> {
    const handler = this.registry.get(invocation.tool_name);
    if (!handler) {
      return {
        body: `Unknown tool: ${invocation.tool_name}`,
        success: false,
      };
    }
    try {
      return await handler.handle(invocation);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { body: `Tool error: ${message}`, success: false };
    }
  }
}
