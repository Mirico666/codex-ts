// 对应 codex-rs/exec/src/event_processor_with_human_output.rs（阶段一简化版）。
//
// 原实现会给配置摘要、工具调用、diff、token 用量做彩色排版。
// 阶段一只有纯文本回复：增量输出到 stdout，错误输出到 stderr，轮次结束时换行。

import type { EventMsg } from "@codex-ts/protocol";
import type { EventProcessor } from "./event_processor";

export class EventProcessorWithHumanOutput implements EventProcessor {
  private saw_streamed_text = false;
  private needs_newline = false;

  process_event(msg: EventMsg): void {
    switch (msg.type) {
      case "agent_message_content_delta":
        // 实时流式输出 assistant 文本增量。
        process.stdout.write(msg.delta);
        this.saw_streamed_text = true;
        this.needs_newline = true;
        break;

      case "agent_message":
        // 若前面没有收到任何 delta（例如兼容服务端只发送完整消息），则直接输出整条消息。
        if (!this.saw_streamed_text) {
          process.stdout.write(msg.message);
          this.needs_newline = true;
        }
        break;

      case "error":
        process.stderr.write(`Error: ${msg.message}\n`);
        break;

      case "turn_complete":
        if (this.needs_newline) {
          process.stdout.write("\n");
          this.needs_newline = false;
        }
        this.saw_streamed_text = false;
        break;

      default:
        // session_configured / turn_started / token_count 在人类可读模式下不输出。
        break;
    }
  }
}
