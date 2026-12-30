// 对应 codex-rs/core/src/session/turn.rs（阶段二子集）。
//
// 阶段二还原的核心结构：
//   run_turn -> build_prompt -> run_sampling_request（工具循环）
// 与原项目的差距：hooks、自动压缩、技能/插件注入、审批编排、diff 追踪仍未实现。
//
// 阶段二的关键变化：run_sampling_request 从「单次采样」变成循环：
//   采样 -> 收集 function_call -> ToolCallRuntime 并发执行 -> 回填 function_call_output
//   -> 再采样，直到模型不再调用工具。

import { randomUUID } from "node:crypto";
import {
  function_call_output_item,
  input_text,
  message_item,
  type ResponseItem,
  type UserInput,
} from "@codex-ts/protocol";
import type { ModelClientSession } from "../client";
import type { Prompt } from "../client_common";
import { ToolCallRuntime, type ToolCallRequest } from "../tools/parallel";
import type { Session } from "./session";
import type { TurnContext } from "./turn_context";

/**
 * 对应 turn.rs 的 build_prompt。
 * 阶段二把 turn_context.tool_router 中的工具规格放入 tools，交给 ModelClient 发送。
 */
export function build_prompt(input: ResponseItem[], turn_context: TurnContext): Prompt {
  return {
    input,
    tools: turn_context.tool_router.tool_specs(),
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
 * 对应 turn.rs 的 run_turn：一次「用户输入 -> 模型回复（可含多轮工具调用）」的完整 turn。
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

  // 2. 采样 + 工具循环，直到模型给出最终文本。
  return run_sampling_request(sess, turn_context, client_session);
}

/**
 * 对应 turn.rs 的 run_sampling_request（阶段二工具循环简化版）：
 * 每轮构造 Prompt -> 流式消费 ResponseEvent -> 收集 function_call ->
 * 执行工具并回填 function_call_output -> 进入下一轮；没有工具调用则结束。
 */
async function run_sampling_request(
  sess: Session,
  turn_context: TurnContext,
  client_session: ModelClientSession,
): Promise<string | null> {
  const runtime = new ToolCallRuntime(turn_context.tool_router);
  let last_agent_message: string | null = null;

  for (;;) {
    const prompt = build_prompt(sess.get_history(), turn_context);
    const tool_calls: ToolCallRequest[] = [];
    // 流式增量事件需要一个 item_id。原项目使用服务端返回的 item.id；
    // 阶段一/二在 item.done 之前拿不到 id，因此本地生成一个（后续处理 output_item.added 后对齐）。
    const message_item_id = `msg_${randomUUID()}`;

    for await (const event of client_session.stream(prompt, turn_context.model_info)) {
      switch (event.type) {
        case "created":
          // 服务端已创建响应；阶段二无需记录 response_id。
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
          } else if (item.type === "function_call") {
            // 阶段二：记录待执行的工具调用，等本轮响应结束后统一调度。
            tool_calls.push({
              call_id: item.call_id,
              name: item.name,
              arguments: item.arguments,
            });
          }
          // reasoning 等其它 item 只记录进历史。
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

    // 本轮没有任何工具调用：模型已给出最终回复，结束 turn。
    if (tool_calls.length === 0) {
      return last_agent_message;
    }

    // 并发执行同一响应中的全部工具调用，并按调用顺序把结果回填历史。
    const results = await runtime.dispatch_all(tool_calls, sess, turn_context);
    for (const result of results) {
      sess.record_items([function_call_output_item(result.call_id, result.output.body)]);
    }
    // 回到循环顶部：把模型回复 + 工具输出一起送入下一次采样。
  }
}
