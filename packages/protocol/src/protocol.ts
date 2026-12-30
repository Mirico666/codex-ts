// 对应 codex-rs/protocol/src/protocol.rs
//
// 原项目在该文件中定义了全部 Op（输入）与 EventMsg（输出）协议。
// 阶段一只复现「用户输入 -> 模型采样 -> 文本输出 -> 轮次结束」这条最小链路
// 真正用到的事件类型；其余变体在后续阶段按需追加，避免产生死代码。
//
// Rust 侧使用 #[serde(tag = "type", rename_all = "snake_case")]，
// 因此 TypeScript 侧同样用 snake_case 的 `type` 字段作为判别式。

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
  | ({ type: "session_configured" } & SessionConfiguredEvent);

/** 对应 protocol.rs 的 Event：`id` 关联触发它的 Submission，`msg` 为事件负载。 */
export interface Event {
  id: SubmissionId;
  msg: EventMsg;
}
