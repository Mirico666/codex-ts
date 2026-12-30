// 对应 codex-rs/exec/src/event_processor.rs
//
// 原项目 trait 还包含 output() / print_config_summary() / print_thread_started() /
// process_server_notification() / print_final_output()。阶段一还没有配置摘要、
// 工具调用与最终输出文件，先把接口收敛为处理单个 EventMsg 的最小形态。

import type { EventMsg } from "@codex-ts/protocol";

export interface EventProcessor {
  /** 处理一条来自会话的事件。 */
  process_event(msg: EventMsg): void;
}
