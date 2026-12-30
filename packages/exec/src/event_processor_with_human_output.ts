// 对应 codex-rs/exec/src/event_processor_with_human_output.rs（阶段二简化版）。
//
// 原实现会给配置摘要、工具调用、diff、token 用量做彩色排版。
// 阶段二在阶段一纯文本输出的基础上，加入命令执行的可读展示与审批交互：
//   - ExecCommandBegin  -> 打印 `$ <cmd>`
//   - ExecCommandOutputDelta -> 直接写输出（stdout/stderr 分流）
//   - ExecCommandEnd    -> 失败/拒绝时给出提示
//   - ExecApprovalRequest -> TTY 下询问 y/N；非 TTY 自动拒绝

import { createInterface } from "node:readline/promises";
import type { EventMsg, ReviewDecision } from "@codex-ts/protocol";
import type { ApprovalSubmitter, EventProcessor } from "./event_processor";

export interface HumanOutputOptions {
  submit_approval: ApprovalSubmitter;
  /** 是否有可交互终端（process.stdin.isTTY）；无则审批一律拒绝。 */
  interactive: boolean;
}

/** 从 argv 中取出脚本部分用于展示：shell 包装为 [shell, "-lc", script] 或 [cmd.exe, ..., script]。 */
function display_command(command: string[]): string {
  if (command.length >= 3) {
    return command[command.length - 1] as string;
  }
  return command.join(" ");
}

export class EventProcessorWithHumanOutput implements EventProcessor {
  private saw_streamed_text = false;
  private needs_newline = false;

  constructor(private readonly options: HumanOutputOptions) {}

  async process_event(msg: EventMsg): Promise<void> {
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

      case "exec_command_begin":
        if (this.needs_newline) {
          process.stdout.write("\n");
          this.needs_newline = false;
        }
        this.saw_streamed_text = false;
        process.stdout.write(`$ ${display_command(msg.command)}\n`);
        break;

      case "exec_command_output_delta": {
        const chunk = Buffer.from(msg.chunk, "base64").toString("utf8");
        if (chunk === "") {
          break;
        }
        if (msg.stream === "stderr") {
          process.stderr.write(chunk);
        } else {
          process.stdout.write(chunk);
        }
        this.needs_newline = !chunk.endsWith("\n");
        break;
      }

      case "exec_command_end":
        if (this.needs_newline) {
          process.stdout.write("\n");
          this.needs_newline = false;
        }
        if (msg.status === "declined") {
          process.stdout.write("[command declined]\n");
        } else if (msg.exit_code !== 0 || msg.status === "failed") {
          process.stderr.write(`[command exited with code ${msg.exit_code}]\n`);
        }
        break;

      case "exec_approval_request": {
        // 对应原项目 human 输出层把审批请求呈现给用户并提交 ReviewDecision。
        const decision = await this.ask_approval(msg.command, msg.reason);
        await this.options.submit_approval(msg.call_id, decision);
        break;
      }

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

  private async ask_approval(command: string[], reason?: string): Promise<ReviewDecision> {
    if (!this.options.interactive) {
      // 非交互环境无法询问用户：直接拒绝，把原因回传给模型。
      return { type: "denied", rejection: "no interactive terminal available for approval" };
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const suffix = reason ? ` (${reason})` : "";
      const answer = (await rl.question(`Approve command \`${display_command(command)}\`?${suffix} [y/N] `))
        .trim()
        .toLowerCase();
      if (answer === "y" || answer === "yes") {
        return { type: "approved" };
      }
      return { type: "denied", rejection: "user denied" };
    } finally {
      rl.close();
    }
  }
}
