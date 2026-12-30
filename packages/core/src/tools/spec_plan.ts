// 对应 codex-rs/core/src/tools/spec_plan.rs（阶段二简化）。
//
// 原项目 spec_plan 依据模型能力、feature flags、MCP、多智能体配置等生成完整
// 工具计划（ToolRouter + model_visible_specs + registry）。
// 阶段二简化为固定计划：两个内置工具（exec_command / apply_patch）及其处理器注册。

import type { ResponsesApiTool } from "@codex-ts/codex-api";
import { create_apply_patch_tool } from "./handlers/apply_patch_spec";
import { ApplyPatchHandler } from "./handlers/apply_patch";
import { ExecCommandHandler } from "./handlers/exec_command";
import { create_exec_command_tool } from "./handlers/shell_spec";
import { ToolRegistry } from "./registry";
import { ToolRouter } from "./router";

/** 阶段二对模型暴露的工具规格列表（build_prompt 的 tools 字段来源）。 */
export function build_tool_specs(): ResponsesApiTool[] {
  return [create_exec_command_tool(), create_apply_patch_tool()];
}

/** 构建并注册全部内置工具的 ToolRouter（对应原项目 spec_plan 的 finalize 流程）。 */
export function build_tool_router(): ToolRouter {
  const registry = new ToolRegistry();
  registry.register(new ExecCommandHandler());
  registry.register(new ApplyPatchHandler());
  return new ToolRouter(registry);
}
