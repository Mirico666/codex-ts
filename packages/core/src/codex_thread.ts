// 对应 codex-rs/core/src/codex_thread.rs（阶段二子集）。
//
// 原项目 CodexThread 是 ThreadManager 返回给前端（TUI / app-server / exec）的线程句柄，
// 内部持有 Session 与 SessionIo。阶段二保留最小面：提交 turn 输入、提交协议 Op
// （审批决策）、读取事件、关闭等待。

import type { Event, Op, UserInput } from "@codex-ts/protocol";
import type { Session } from "./session/session";
import type { TurnInputSubmission } from "./session/submission";

export class CodexThread {
  constructor(private readonly session: Session) {}

  /** 对应 session/mod.rs 的 submit_turn_input（原项目由调用方经 SessionIo 提交）。 */
  async submit_turn_input(input: UserInput[]): Promise<TurnInputSubmission> {
    return this.session.submit_turn_input(input);
  }

  /** 对应 CodexThread::submit(op: Op) -> CodexResult<String>：提交协议 Op 并返回 submission id。 */
  async submit(op: Op): Promise<string> {
    return this.session.submit_op(op);
  }

  /** 对应 SessionIo::next_event：读取下一条事件，会话关闭后返回 null。 */
  async next_event(): Promise<Event | null> {
    return this.session.next_event();
  }

  /** 对应 CodexThread::shutdown_and_wait。 */
  async shutdown_and_wait(): Promise<void> {
    return this.session.shutdown_and_wait();
  }
}
