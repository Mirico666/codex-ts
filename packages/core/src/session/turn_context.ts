// 对应 codex-rs/core/src/session/turn_context.rs
//
// 原项目 TurnContext 字段非常多（权限、环境、遥测、扩展数据等）。
// 阶段一只保留「一次 turn 执行模型请求」真正需要的字段，名称与 Rust 保持一致。
// 说明：原项目的 model_info 存放在 ResolvedStepSettings、base_instructions 来自模型目录，
// 阶段一为降低抽象层级直接放在 TurnContext 上。

import type { ModelInfo } from "@codex-ts/protocol";
import type { Config } from "../config";
import type { ToolRouter } from "../tools/router";

export interface TurnContext {
  /** 对应 Rust 字段 sub_id：一次 turn 的唯一 ID。 */
  sub_id: string;
  /** 对应 Rust 字段 config：本次 turn 生效的配置快照。 */
  config: Config;
  /** 对应 Rust 字段 cwd：本次 turn 的工作目录。 */
  cwd: string;
  /** 本次请求使用的模型信息（阶段一简化，直接挂在 TurnContext 上）。 */
  model_info: ModelInfo;
  /** 系统基础指令（原项目来自模型目录的 instructions_template）。 */
  base_instructions: string;
  /** 对应 Rust 字段 tool_router：本次 turn 的工具规格与分发器（阶段二引入）。 */
  tool_router: ToolRouter;
}
