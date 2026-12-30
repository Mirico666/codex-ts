// 对应 codex-rs/core/src/session/mod.rs 与 session/session.rs（阶段二子集）。
//
// 原项目 Session::spawn 会初始化大量服务（鉴权、MCP、技能、插件、rollout 存储、环境等），
// 本阶段只保留：
//   - 两条通道：tx_sub（提交队列）与 rx_event（事件流）
//   - 启动 submission_loop 后台任务
//   - 对话历史（history）与 token 累计
//   - 审批等待表（pending_approvals）：ExecApprovalRequest 事件 <-> Op::ExecApproval
// 原项目用 SessionIo 把 tx_sub/rx_event 暴露给 CodexThread；TS 侧直接由 Session 持有。

import { randomUUID } from "node:crypto";
import type {
  Event,
  EventMsg,
  Op,
  ParsedCommand,
  ResponseItem,
  ReviewDecision,
  TokenUsage,
  UserInput,
} from "@codex-ts/protocol";
import { DEFAULT_MODEL } from "@codex-ts/protocol";
import type { ModelClient } from "../client";
import type { Config } from "../config";
import { AsyncQueue } from "../utils/async_queue";
import { submission_loop } from "./handlers";
import type { Submission, SubmissionOp, TurnInputSubmission } from "./submission";
import type { TurnContext } from "./turn_context";

export interface SessionSpawnArgs {
  config: Config;
  model_client: ModelClient;
}

/** 发起审批请求时需要携带的字段（对应 ExecApprovalRequestEvent 去掉自动生成字段）。 */
export interface ExecApprovalRequestParams {
  call_id: string;
  turn_id: string;
  command: string[];
  cwd: string;
  reason?: string;
  parsed_cmd: ParsedCommand[];
}

function zero_token_usage(): TokenUsage {
  return {
    input_tokens: 0,
    cached_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
  };
}

export class Session {
  /** 对应 Rust 字段 thread_id / session_id（阶段一两者共用同一 UUID）。 */
  readonly thread_id: string;
  readonly config: Config;
  readonly model_client: ModelClient;

  private readonly tx_sub = new AsyncQueue<Submission>();
  private readonly rx_event = new AsyncQueue<Event>();
  private readonly event_iterator: AsyncIterator<Event>;

  private history: ResponseItem[] = [];
  private active_submission_id = "init";
  private total_token_usage: TokenUsage = zero_token_usage();
  private loop_done: Promise<void> = Promise.resolve();

  /** 待处理审批：key 为 call_id（对应原项目审查通道的 submission id）。 */
  private readonly pending_approvals = new Map<string, (decision: ReviewDecision) => void>();
  /** 正在执行的 turn 任务（阶段二允许多个提交并发处理，需跟踪以便优雅关闭）。 */
  private readonly pending_turns = new Set<Promise<void>>();

  private constructor(config: Config, model_client: ModelClient) {
    this.thread_id = randomUUID();
    this.config = config;
    this.model_client = model_client;
    this.event_iterator = this.rx_event[Symbol.asyncIterator]();
  }

  /**
   * 对应 Session::spawn / initialize：
   * 创建队列、启动 submission_loop，并推送首条 SessionConfigured 事件。
   */
  static async spawn(args: SessionSpawnArgs): Promise<Session> {
    const sess = new Session(args.config, args.model_client);
    sess.loop_done = submission_loop(sess, sess.tx_sub);
    sess.rx_event.push({
      id: "init",
      msg: {
        type: "session_configured",
        session_id: sess.thread_id,
        thread_id: sess.thread_id,
        model: sess.config.model ?? DEFAULT_MODEL,
        model_provider_id: sess.config.model_provider_id,
        cwd: sess.config.cwd,
      },
    });
    return sess;
  }

  /**
   * 对应 session/mod.rs 的 submit_turn_input：
   * 生成 submission id，把请求放入提交队列，并等待 Core admit 返回 turn_id。
   */
  async submit_turn_input(input: UserInput[]): Promise<TurnInputSubmission> {
    const id = randomUUID();
    return new Promise<TurnInputSubmission>((resolve) => {
      const op: SubmissionOp = {
        kind: "turn_input",
        request: { input: { type: "user_input", content: input } },
        reply: resolve,
      };
      this.tx_sub.push({ id, op });
    });
  }

  /**
   * 对应 CodexThread::submit(op: Op) -> String：
   * 提交一条协议输入（阶段二只有 ExecApproval），返回 submission id。
   */
  async submit_op(op: Op): Promise<string> {
    const id = randomUUID();
    await new Promise<void>((resolve) => {
      const submission_op: SubmissionOp = {
        kind: "protocol",
        op,
        reply: () => resolve(),
      };
      this.tx_sub.push({ id, op: submission_op });
    });
    return id;
  }

  /** 对应 Session::next_event：从事件流取出一条事件；队列关闭后返回 null。 */
  async next_event(): Promise<Event | null> {
    const result = await this.event_iterator.next();
    return result.done ? null : result.value;
  }

  /** 对应 Session::send_event：向事件流推送一条 EventMsg。 */
  send_event(_turn_context: TurnContext, msg: EventMsg): void {
    this.rx_event.push({ id: this.active_submission_id, msg });
  }

  /** 记录当前正在处理的 submission id，使事件能关联到提交（Event.id）。 */
  set_active_submission(submission_id: string): void {
    this.active_submission_id = submission_id;
  }

  /**
   * 对应审批链路：发出 ExecApprovalRequest 事件并等待 Op::ExecApproval。
   * 原项目通过 oneshot 通道 + submission id 关联；阶段二用 call_id 关联。
   */
  request_exec_approval(params: ExecApprovalRequestParams): Promise<ReviewDecision> {
    return new Promise<ReviewDecision>((resolve) => {
      this.pending_approvals.set(params.call_id, resolve);
      this.rx_event.push({
        id: this.active_submission_id,
        msg: {
          type: "exec_approval_request",
          call_id: params.call_id,
          turn_id: params.turn_id,
          started_at_ms: Date.now(),
          command: params.command,
          cwd: params.cwd,
          reason: params.reason,
          parsed_cmd: params.parsed_cmd,
        },
      });
    });
  }

  /** 对应 submission_loop 处理 Op::ExecApproval：唤醒等待中的审批请求。 */
  resolve_exec_approval(id: string, decision: ReviewDecision): void {
    const resolve = this.pending_approvals.get(id);
    if (!resolve) {
      return;
    }
    this.pending_approvals.delete(id);
    resolve(decision);
  }

  /** 跟踪后台 turn 任务（submission_loop 以「启动但不阻塞」的方式运行 turn）。 */
  track_turn(promise: Promise<void>): void {
    this.pending_turns.add(promise);
    void promise.finally(() => {
      this.pending_turns.delete(promise);
    });
  }

  /** 对应 ContextManager 的历史读写（阶段二放在 Session 上，阶段四迁移为独立模块）。 */
  record_items(items: ResponseItem[]): void {
    this.history.push(...items);
  }

  get_history(): ResponseItem[] {
    return [...this.history];
  }

  /** 累计 token 用量（原项目由 session 的 token_info / context_manager 维护）。 */
  record_token_usage(last: TokenUsage): void {
    this.total_token_usage = {
      input_tokens: this.total_token_usage.input_tokens + last.input_tokens,
      cached_input_tokens: this.total_token_usage.cached_input_tokens + last.cached_input_tokens,
      output_tokens: this.total_token_usage.output_tokens + last.output_tokens,
      reasoning_output_tokens:
        this.total_token_usage.reasoning_output_tokens + last.reasoning_output_tokens,
      total_tokens: this.total_token_usage.total_tokens + last.total_tokens,
    };
  }

  get_total_token_usage(): TokenUsage {
    return { ...this.total_token_usage };
  }

  /** 对应 Session::shutdown_and_wait：关闭提交队列并等待后台任务退出。 */
  async shutdown_and_wait(): Promise<void> {
    this.tx_sub.close();
    // 释放仍在等待的审批，避免 turn 永久挂起。
    for (const resolve of this.pending_approvals.values()) {
      resolve({ type: "denied", rejection: "session shutting down" });
    }
    this.pending_approvals.clear();
    await this.loop_done;
    await Promise.all([...this.pending_turns]);
    this.rx_event.close();
  }
}
