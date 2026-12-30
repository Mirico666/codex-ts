// 对应 codex-rs/core/src/tools/registry.rs（阶段二简化）。
//
// 原项目 ToolRegistry 保存 RegisteredTool（runtime / exposure / namespace 等），
// 支持 trusted / external 注册、可见性过滤与原生审核。
// 阶段二简化为：按工具名注册 ToolHandler，并能列出对模型可见的工具规格。

import type { ResponsesApiTool } from "@codex-ts/codex-api";
import type { ToolInvocation, ToolOutput } from "./context";

/** 对应 registry.rs 的 CoreToolRuntime / ToolExecutor 的最小接口。 */
export interface ToolHandler {
  /** 工具名（与 Responses API function.name 一致）。 */
  name(): string;
  /** 暴露给模型的 JSON Schema 规格。 */
  spec(): ResponsesApiTool;
  /** 执行一次工具调用。 */
  handle(invocation: ToolInvocation): Promise<ToolOutput>;
}

export class ToolRegistry {
  private readonly handlers = new Map<string, ToolHandler>();

  /** 对应 registry.rs 的 register_trusted。 */
  register(handler: ToolHandler): void {
    this.handlers.set(handler.name(), handler);
  }

  /** 对应 registry.rs 的 registered_tool。 */
  get(name: string): ToolHandler | undefined {
    return this.handlers.get(name);
  }

  /** 对应 registry.rs 中收集模型可见工具规格的逻辑。 */
  tool_specs(): ResponsesApiTool[] {
    return [...this.handlers.values()].map((handler) => handler.spec());
  }
}
