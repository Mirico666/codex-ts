// 对应 codex-rs/core/src/session/handlers.rs（阶段二子集）。
//
// 原项目 submission_loop 负责消费提交队列并按 Op / SubmissionOp 分发：
//   Op::Interrupt / Op::ExecApproval / ... / SubmissionOp::TurnInput -> turn_input::admit
// 阶段二加入 Protocol 提交分支：处理 Op::ExecApproval（审批决策），
// 并让 TurnInput 不再阻塞提交队列——否则 turn 等待审批时无法收到审批 Op。

import { randomUUID } from "node:crypto";
import { DEFAULT_MODEL, model_info_for_slug, type Op } from "@codex-ts/protocol";
import { BASE_INSTRUCTIONS } from "../prompts/base_instructions";
import { build_tool_router } from "../tools/spec_plan";
import type { AsyncQueue } from "../utils/async_queue";
import type { Session } from "./session";
import type { Submission, SubmissionOp } from "./submission";
import { run_turn } from "./turn";
import type { TurnContext } from "./turn_context";

type TurnInputOp = Extract<SubmissionOp, { kind: "turn_input" }>;

/**
 * 对应 handlers.rs 的 submission_loop。
 * turn_input 以前后台任务方式启动（不阻塞后续提交），protocol 提交同步处理。
 */
export async function submission_loop(
  sess: Session,
  rx_sub: AsyncQueue<Submission>,
): Promise<void> {
  for await (const sub of rx_sub) {
    switch (sub.op.kind) {
      case "turn_input": {
        const turn = handle_turn_input(sess, sub, sub.op);
        sess.track_turn(turn);
        break;
      }
      case "protocol": {
        handle_protocol_op(sess, sub.op.op);
        sub.op.reply(sub.id);
        break;
      }
    }
  }
}

/** 对应 handlers.rs 中按 Op 分发的主逻辑（阶段二只有 Op::ExecApproval）。 */
function handle_protocol_op(sess: Session, op: Op): void {
  switch (op.type) {
    case "exec_approval":
      sess.resolve_exec_approval(op.id, op.decision);
      break;
  }
}

/**
 * 对应 handlers.rs 中 TurnInput admit 之后启动常规 turn 的流程。
 * 原项目先回复 TurnInputSubmission，再通过 task 系统启动 run_turn；
 * 阶段二仍简化为同函数内直接执行（由 submission_loop 负责不阻塞等待）。
 */
async function handle_turn_input(
  sess: Session,
  sub: Submission,
  op: TurnInputOp,
): Promise<void> {
  const turn_id = randomUUID();

  // 对应 admit 阶段：立即回复调用方 turn_id。
  op.reply({ turn_id });

  sess.set_active_submission(sub.id);

  const turn_context: TurnContext = {
    sub_id: turn_id,
    config: sess.config,
    cwd: sess.config.cwd,
    model_info: model_info_for_slug(sess.config.model ?? DEFAULT_MODEL),
    base_instructions: sess.config.base_instructions ?? BASE_INSTRUCTIONS,
    tool_router: build_tool_router(),
  };

  // 对应原项目 turn 启动时发送的 TurnStarted 事件。
  sess.send_event(turn_context, { type: "turn_started", turn_id });

  try {
    const client_session = sess.model_client.new_session();
    const last_agent_message = await run_turn(
      sess,
      turn_context,
      op.request.input.content,
      client_session,
    );
    sess.send_event(turn_context, {
      type: "turn_complete",
      turn_id,
      last_agent_message,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sess.send_event(turn_context, { type: "error", message });
    sess.send_event(turn_context, {
      type: "turn_complete",
      turn_id,
      last_agent_message: null,
      error: { message },
    });
  }
}
