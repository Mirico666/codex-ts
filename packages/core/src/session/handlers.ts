// 对应 codex-rs/core/src/session/handlers.rs（阶段一子集）。
//
// 原项目 submission_loop 负责消费提交队列并按 Op / SubmissionOp 分发：
//   Op::Interrupt / Op::RealtimeConversationStart / ... / SubmissionOp::TurnInput -> turn_input::admit
// 阶段一只保留 TurnInput：admit 返回 turn_id -> 构建 TurnContext -> 发 TurnStarted ->
// run_turn -> 发 TurnComplete。

import { randomUUID } from "node:crypto";
import { DEFAULT_MODEL, model_info_for_slug } from "@codex-ts/protocol";
import { BASE_INSTRUCTIONS } from "../prompts/base_instructions";
import type { AsyncQueue } from "../utils/async_queue";
import type { Session } from "./session";
import type { Submission, SubmissionOp } from "./submission";
import { run_turn } from "./turn";
import type { TurnContext } from "./turn_context";

type TurnInputOp = Extract<SubmissionOp, { kind: "turn_input" }>;

/** 对应 handlers.rs 的 submission_loop：阶段一按顺序串行处理每个提交。 */
export async function submission_loop(
  sess: Session,
  rx_sub: AsyncQueue<Submission>,
): Promise<void> {
  for await (const sub of rx_sub) {
    await handle_submission(sess, sub);
  }
}

/** 对应 submission_loop 中的 match sub.op：阶段一只有 turn_input 一个分支。 */
async function handle_submission(sess: Session, sub: Submission): Promise<void> {
  switch (sub.op.kind) {
    case "turn_input":
      await handle_turn_input(sess, sub, sub.op);
      break;
  }
}

/**
 * 对应 handlers.rs 中 TurnInput admit 之后启动常规 turn 的流程。
 * 原项目先回复 TurnInputSubmission，再通过 task 系统启动 run_turn；
 * 阶段一简化为回复后直接 await run_turn（一个 turn 串行执行）。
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
