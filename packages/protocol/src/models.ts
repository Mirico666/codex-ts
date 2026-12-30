// 对应 codex-rs/protocol/src/models.rs 中与 Responses API 交互的输入/输出项。
//
// 阶段二新增 function_call / function_call_output 两种形态：
// 模型返回 function_call（工具名 + JSON 参数字符串 + call_id），
// 客户端执行后把结果包装成 function_call_output 写回历史，供下一次采样。

/** 对应 ContentItem 的文本形态（input_text / output_text）。 */
export type ContentItem =
  | { type: "input_text"; text: string }
  | { type: "output_text"; text: string };

/** 对应 models.rs 的 input_text() 构造器。 */
export function input_text(text: string): ContentItem {
  return { type: "input_text", text };
}

/**
 * 对应 models.rs 的 ResponseItem 枚举（阶段二子集）。
 * serde 为 `tag = "type"` + snake_case：
 *   Message -> "message"，Reasoning -> "reasoning"，
 *   FunctionCall -> "function_call"，FunctionCallOutput -> "function_call_output"。
 */
export type ResponseItem =
  | { type: "message"; role: string; content: ContentItem[] }
  | { type: "reasoning"; id?: string; summary: unknown[]; encrypted_content?: string | null }
  | {
      type: "function_call";
      id?: string;
      /** 模型调用的工具名（如 exec_command / apply_patch）。 */
      name: string;
      /** 工具参数的 JSON 字符串（原项目同名同形态）。 */
      arguments: string;
      /** 关联调用与结果的 id。 */
      call_id: string;
      status?: string;
    }
  | {
      type: "function_call_output";
      call_id: string;
      /** 工具执行结果文本（原项目为 FunctionCallOutputPayload：文本或内容项数组）。 */
      output: string;
    };

/** 构造 `ResponseItem::Message`，对应原项目各处直接写的 `ResponseItem::Message { role, content, .. }`。 */
export function message_item(role: string, content: ContentItem[]): ResponseItem {
  return { type: "message", role, content };
}

/** 构造 `ResponseItem::FunctionCallOutput`（原项目写作 `ResponseItem::FunctionCallOutput { call_id, output }`）。 */
export function function_call_output_item(call_id: string, output: string): ResponseItem {
  return { type: "function_call_output", call_id, output };
}
