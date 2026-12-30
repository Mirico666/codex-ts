// 对应 codex-rs/core/src/session/turn.rs（阶段一子集）。
//
// 本阶段还原的核心结构：
//   run_turn -> build_prompt -> run_sampling_request
// 原项目 run_turn 还会执行 hooks、自动压缩、技能/插件注入、工具调用循环等；
// 这些逻辑在后续阶段按链路逐步加入。阶段一没有任何工具，因此采样循环只跑一轮。

import { randomUUID } from "node:crypto";
import {
  input_text,
  message_item,
  type ResponseItem,
  type UserInput,
} from "@codex-ts/protocol";
import type { ModelClientSession } from "../client";
import type { Prompt } from "../client_common";
import type { Session } from "./session";
import type { TurnContext } from "./turn_context";

/**
 * 对应 turn.rs 的 build_prompt。
 * 阶段一没有工具与输出 schema：tools 为空，parallel_tool_calls 固定 true。
 */
export function build_prompt(input: ResponseItem[], turn_context: TurnContext): Prompt {
  return {
    input,
    tools: [],
    parallel_tool_calls: true,
    base_instructions: { text: turn_context.base_instructions },
  };
}

/** 把 UserInput 转为 ResponseItem：对应原项目把用户提交转成 history item 的逻辑。 */
function input_to_response_items(input: UserInput[]): ResponseItem[] {
  return input.map((item) => message_item("user", [input_text(item.text)]));
}

/** 提取 assistant message 的纯文本。 */
function message_text(item: Extract<ResponseItem, { type: "message" }>): string {
  return item.content.map((content) => content.text).join("");
}

/**
 * 对应 turn.rs 的 run_turn：一次「用户输入 -> 模型回复」的完整 turn。
 * 返回值为 last_agent_message（原函数签名为 CodexResult<Option<String>>）。
 */
export async function run_turn(
  sess: Session,
  turn_context: TurnContext,
  input: UserInput[],
  client_session: ModelClientSession,
): Promise<string | null> {
  // 1. 记录用户输入到历史（原项目由 run_hooks_and_record_input_entries 完成）。
  sess.record_items(input_to_response_items(input));

  // 2. 发起采样；阶段一只有一次请求，无工具循环。
  return run_sampling_request(sess, turn_context, client_session);
}

/**
 * 对应 turn.rs 的 run_sampling_request（阶段一简化版）：
 * 构造 Prompt -> client_session.stream() -> 消费 ResponseEvent -> 写入历史并推送事件。
 */
async function run_sampling_request(
  sess: Session,
  turn_context: TurnContext,
  client_session: ModelClientSession,
): Promise<string | null> {
  const prompt = build_prompt(sess.get_history(), turn_context);

  let last_agent_message: string | null = null;
  // 流式增量事件需要一个 item_id。原项目使用服务端返回的 item.id；
  // 阶段一在 item.done 之前拿不到 id，因此本地生成一个（阶段二处理 output_item.added 后对齐）。
  const message_item_id = `msg_${randomUUID()}`;

  for await (const event of client_session.stream(prompt, turn_context.model_info)) {
    switch (event.type) {
      case "created":
        // 服务端已创建响应；阶段一无需记录 response_id（后续用于历史/追踪）。
        break;

      case "output_text_delta":
        // 对应原项目 stream_events_utils 中对 output_text.delta 的处理：
        // 向事件流发送 AgentMessageContentDelta，供 TUI / exec 实时渲染。
        sess.send_event(turn_context, {
          type: "agent_message_content_delta",
          thread_id: sess.thread_id,
          turn_id: turn_context.sub_id,
          item_id: message_item_id,
          delta: event.delta,
        });
        break;

      case "output_item_done": {
        // 对应原项目 handle_output_item_done：把 complete item 写入历史并按类型处理。
        const item = event.item;
        sess.record_items([item]);

        if (item.type === "message" && item.role === "assistant") {
          const text = message_text(item);
          last_agent_message = text;
          // 对应原项目在 item 完成时发送 AgentMessage（完整消息，供不支持增量的客户端）。
          sess.send_event(turn_context, { type: "agent_message", message: text });
        }
        // 阶段一没有工具：function_call 不会出现；reasoning 等其它 item 只记录进历史。
        break;
      }

      case "completed": {
        // 对应原项目记录 token 用量并发送 TokenCount 事件。
        if (event.token_usage) {
          const usage = event.token_usage;
          sess.record_token_usage(usage);
          sess.send_event(turn_context, {
            type: "token_count",
            info: {
              total_token_usage: sess.get_total_token_usage(),
              last_token_usage: usage,
              model_context_window: turn_context.model_info.context_window,
            },
          });
        }
        break;
      }
    }
  }

  return last_agent_message;
}
