// 对应 codex-rs/protocol/src/protocol.rs
//
// 原项目在该文件中定义了全部 Op（输入）与 EventMsg（输出）协议。
// 阶段一实现了「用户输入 -> 模型采样 -> 文本输出 -> 轮次结束」的最小链路；
// 阶段二加入工具执行相关事件（ExecCommandBegin / OutputDelta / End、
// ExecApprovalRequest）以及审批输入 Op::ExecApproval。
//
// Rust 侧使用 #[serde(tag = "type", rename_all = "snake_case")]，
// 因此 TypeScript 侧同样用 snake_case 的 `type` 字段作为判别式。

import type { ExecApprovalRequestEvent } from "./approvals";

export type SubmissionId = string;

/** 对应 protocol.rs 的 ErrorEvent（阶段一省略 codex_error_info 等可选字段）。 */
export interface ErrorEvent {
  message: string;
}

/** 对应 protocol.rs 的 TurnStartedEvent（阶段一省略归因等可选字段）。 */
export interface TurnStartedEvent {
  turn_id: string;
  client_turn_id?: string;
}

/** 对应 protocol.rs 的 TurnCompleteEvent（阶段一省略 token 统计等可选字段）。 */
export interface TurnCompleteEvent {
  turn_id: string;
  client_turn_id?: string;
  last_agent_message: string | null;
  error?: ErrorEvent;
}

/** 对应 protocol.rs 的 AgentMessageEvent。 */
export interface AgentMessageEvent {
  message: string;
}

/** 对应 protocol.rs 的 AgentMessageContentDeltaEvent（流式文本增量）。 */
export interface AgentMessageContentDeltaEvent {
  thread_id: string;
  turn_id: string;
  item_id: string;
  delta: string;
}

/** 对应 protocol.rs 的 TokenUsage（保留核心计数字段）。 */
export interface TokenUsage {
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
}

/** 对应 protocol.rs 的 TokenUsageInfo。 */
export interface TokenUsageInfo {
  total_token_usage: TokenUsage;
  last_token_usage: TokenUsage;
  model_context_window: number | null;
}

/** 对应 protocol.rs 的 TokenCountEvent。 */
export interface TokenCountEvent {
  info: TokenUsageInfo | null;
}

/** 对应 protocol.rs 的 SessionConfiguredEvent（阶段一只保留关键字段）。 */
export interface SessionConfiguredEvent {
  session_id: string;
  thread_id: string;
  model: string;
  model_provider_id: string;
  cwd: string;
}

/**
 * 对应 protocol.rs 的 AskForApproval（kebab-case 序列化）。
 * - untrusted：除非命中 execpolicy 安全规则，否则命令需要用户审批；
 * - on-request：模型/调用方决定是否请求审批（阶段二无沙箱，等价于直接执行）；
 * - never：从不询问用户。
 */
export type AskForApproval = "untrusted" | "on-request" | "never";

/**
 * 对应 protocol.rs 的 ReviewDecision（简化形态）。
 * 原枚举有 8 个变体（含会话级批准、execpolicy 修订等）；阶段二只保留
 * approved / denied 两种语义，字段名保持不变。
 */
export type ReviewDecision =
  | { type: "approved" }
  | { type: "denied"; rejection: string };

/** 对应 parse_command.rs 的 ParsedCommand（阶段二只保留 unknown 形态）。 */
export type ParsedCommand = { type: "unknown"; command: string };

/** 对应 protocol.rs 的 ExecCommandSource。 */
export type ExecCommandSource = "agent" | "user";

/** 对应 protocol.rs 的 ExecCommandStatus。 */
export type ExecCommandStatus = "completed" | "failed" | "declined";

/** 对应 protocol.rs 的 ExecCommandBeginEvent（省略 plugin_id / script_path 等可选字段）。 */
export interface ExecCommandBeginEvent {
  call_id: string;
  turn_id: string;
  started_at_ms: number;
  command: string[];
  cwd: string;
  parsed_cmd: ParsedCommand[];
  source: ExecCommandSource;
}

/** 对应 protocol.rs 的 ExecCommandOutputDeltaEvent（chunk 原为 base64 字节，TS 侧保持 base64）。 */
export interface ExecCommandOutputDeltaEvent {
  call_id: string;
  stream: "stdout" | "stderr";
  chunk: string;
}

/** 对应 protocol.rs 的 ExecCommandEndEvent（duration 原为 Rust Duration，TS 用毫秒数）。 */
export interface ExecCommandEndEvent {
  call_id: string;
  turn_id: string;
  completed_at_ms: number;
  command: string[];
  cwd: string;
  parsed_cmd: ParsedCommand[];
  source: ExecCommandSource;
  aggregated_output: string;
  exit_code: number;
  duration_ms: number;
  status: ExecCommandStatus;
}

/**
 * 对应 protocol.rs 的 EventMsg 枚举。
 * Rust 的 newtype variant（如 Error(ErrorEvent)）在 internally tagged 序列化下
 * 会把负载字段平铺到顶层，所以这里直接展开。
 */
export type EventMsg =
  | ({ type: "error" } & ErrorEvent)
  | ({ type: "turn_started" } & TurnStartedEvent)
  | ({ type: "turn_complete" } & TurnCompleteEvent)
  | ({ type: "agent_message" } & AgentMessageEvent)
  | ({ type: "agent_message_content_delta" } & AgentMessageContentDeltaEvent)
  | ({ type: "token_count" } & TokenCountEvent)
  | ({ type: "session_configured" } & SessionConfiguredEvent)
  | ({ type: "exec_command_begin" } & ExecCommandBeginEvent)
  | ({ type: "exec_command_output_delta" } & ExecCommandOutputDeltaEvent)
  | ({ type: "exec_command_end" } & ExecCommandEndEvent)
  | ({ type: "exec_approval_request" } & ExecApprovalRequestEvent);

/** 对应 protocol.rs 的 Event：`id` 关联触发它的 Submission，`msg` 为事件负载。 */
export interface Event {
  id: SubmissionId;
  msg: EventMsg;
}

/**
 * 对应 protocol.rs 的 Op 枚举（阶段二只保留 ExecApproval）。
 * 原项目 Op 还有 Interrupt / ExecApproval / PatchApproval / UserInput 等；
 * 后续阶段按链路补充。
 */
export type Op = {
  type: "exec_approval";
  /** 对应审批请求的 submission id（阶段二直接用 call_id 关联）。 */
  id: string;
  turn_id?: string;
  decision: ReviewDecision;
};
