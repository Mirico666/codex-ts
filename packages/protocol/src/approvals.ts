// 对应 codex-rs/protocol/src/approvals.rs（阶段二子集）。
//
// 原文件包含 ExecApprovalRequestEvent / ApplyPatchApprovalRequestEvent 以及
// 各类审批决策辅助；阶段二只实现「命令执行审批」这一条链路。

import type { ParsedCommand } from "./protocol";

/**
 * 对应 approvals.rs 的 ExecApprovalRequestEvent（简化字段）。
 * 由 core 在 unstrusted 审批策略下、命令未命中安全规则时发出，
 * 前端收到后应通过 `Op::ExecApproval` 提交 ReviewDecision。
 */
export interface ExecApprovalRequestEvent {
  /** 关联本次命令执行的 call_id（对应原项目 effective_approval_id 的默认值）。 */
  call_id: string;
  /** 所属 turn 的 id。 */
  turn_id: string;
  started_at_ms: number;
  /** 待执行的命令 argv。 */
  command: string[];
  /** 命令工作目录。 */
  cwd: string;
  /** 可选的人类可读原因（如为什么需要审批）。 */
  reason?: string;
  parsed_cmd: ParsedCommand[];
}
