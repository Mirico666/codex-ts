// 对应 codex-rs/core/src/session/submission.rs
//
// 原项目 Submission 携带 SubmissionOp（Protocol(Op) / TurnInput / Answer / ...），
// 由 submission_loop 依次消费。阶段一只有 TurnInput；
// 阶段二加入 Protocol(Op) 分支，用于提交审批决策（Op::ExecApproval）。

import type { Op, SubmissionId, UserInput } from "@codex-ts/protocol";

/**
 * 对应 protocol/turn_input.rs 的 TurnInput 枚举（阶段二仍只有 UserInput 变体）。
 * 原变体字段：`UserInput { content: Vec<UserInput>, client_id: Option<String> }`。
 */
export type TurnInput = { type: "user_input"; content: UserInput[] };

/**
 * 对应 protocol/turn_input.rs 的 TurnInputRequest（阶段二保留 input）。
 * 原结构还包含 thread_settings、start 选项、trace 等，用于控制 turn 的启动方式。
 */
export interface TurnInputRequest {
  input: TurnInput;
}

/**
 * 对应 protocol/turn_input.rs 的 TurnInputSubmission 枚举的 Started 形态。
 * 原枚举还有 NotSubmitted { reason }；阶段二不拒绝输入，故省略。
 */
export interface TurnInputSubmission {
  turn_id: string;
}

/** 对应 session/submission.rs 的 SubmissionOp（阶段二子集）。 */
export type SubmissionOp =
  | {
      kind: "turn_input";
      request: TurnInputRequest;
      /** 对应 Rust 的 oneshot::Sender<TurnInputSubmission>：admit 后立即回复。 */
      reply: (submission: TurnInputSubmission) => void;
    }
  | {
      /** 对应 `SubmissionOp::Protocol(Op)`：提交一条输入协议消息。 */
      kind: "protocol";
      op: Op;
      /** 对应提交后返回 submission id 的回执。 */
      reply: (submission_id: string) => void;
    };

/** 对应 session/submission.rs 的 Submission。 */
export interface Submission {
  id: SubmissionId;
  op: SubmissionOp;
}
