// 对应 codex-rs/protocol/src/models.rs 中与 Responses API 交互的输入/输出项。
// 阶段一只有纯文本消息与 reasoning 占位；function_call / function_call_output
// 等工具相关项在阶段二引入。

/** 对应 ContentItem 的文本形态（input_text / output_text）。 */
export type ContentItem =
  | { type: "input_text"; text: string }
  | { type: "output_text"; text: string };

/** 对应 models.rs 的 input_text() 构造器。 */
export function input_text(text: string): ContentItem {
  return { type: "input_text", text };
}

/**
 * 对应 models.rs 的 ResponseItem 枚举（阶段一子集）。
 * serde 为 `tag = "type"` + snake_case：Message -> "message"，Reasoning -> "reasoning"。
 * 服务端返回的 assistant 消息使用 output_text，因此 ContentItem 保留 output_text 形态。
 */
export type ResponseItem =
  | { type: "message"; role: string; content: ContentItem[] }
  | { type: "reasoning"; id?: string; summary: unknown[]; encrypted_content?: string | null };

/** 构造 `ResponseItem::Message`，对应原项目各处直接写的 `ResponseItem::Message { role, content, .. }`。 */
export function message_item(role: string, content: ContentItem[]): ResponseItem {
  return { type: "message", role, content };
}
