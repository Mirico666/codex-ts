// 对应 codex-rs/exec/src/event_processor.rs
//
// 原项目 trait 还包含 output() / print_config_summary() / print_thread_started() /
// process_server_notification() / print_final_output()。
// 阶段二：process_event 变为可异步（审批交互需要等待用户输入并提交 Op::ExecApproval），
// 并新增 ApprovalSubmitter 回调用于把审批决策交回会话。

import type { EventMsg, ReviewDecision } from "@codex-ts/protocol";

/** 前端提交审批决策的回调：对应原项目向会话发送 Op::ExecApproval。 */
export type ApprovalSubmitter = (approval_id: string, decision: ReviewDecision) => Promise<unknown>;

export interface EventProcessor {
  /** 处理一条来自会话的事件；可能触发审批交互等异步动作。 */
  process_event(msg: EventMsg): Promise<void> | void;
}
