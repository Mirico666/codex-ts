// 对应 codex-rs/core/src/tools/handlers/unified_exec.rs 中的 ExecCommandHandler（阶段二简化）。
//
// 原项目 ExecCommandHandler 运行在 unified_exec PTY 会话上：启动进程、按 yield_time_ms
// 返回 session_id、后续 write_stdin 交互；审批与沙箱由 orchestrator 统一编排。
// 阶段二简化为「同步执行一个 shell 命令」：
//   handle:
//     1. 解析参数（cmd / workdir / timeout_ms）
//     2. 审批判定（approvals.ts）→ 必要时发 ExecApprovalRequest 并等待 Op::ExecApproval
//     3. 发 ExecCommandBegin
//     4. core/exec.ts 执行，流式发 ExecCommandOutputDelta
//     5. 发 ExecCommandEnd
//     6. 返回文本结果，由 turn 回填 function_call_output

import path from "node:path";
import type { ExecCommandStatus, ParsedCommand } from "@codex-ts/protocol";
import { exec, DEFAULT_TIMEOUT_MS, type ExecResult } from "../../exec";
import { approval_requirement, request_exec_approval } from "../approvals";
import {
  FunctionCallError,
  parse_arguments,
  type ToolInvocation,
  type ToolOutput,
} from "../context";
import type { ToolHandler } from "../registry";
import { create_exec_command_tool, EXEC_COMMAND_TOOL_NAME } from "./shell_spec";

interface ExecCommandArgs {
  cmd: string;
  workdir?: string;
  timeout_ms?: number;
}

/** 对应 core/src/shell.rs 的 shell 选择逻辑（阶段二简化）。 */
export function build_shell_command(cmd: string): string[] {
  if (process.platform === "win32") {
    return ["cmd.exe", "/d", "/s", "/c", cmd];
  }
  const shell = process.env.SHELL && process.env.SHELL.trim() !== "" ? process.env.SHELL : "/bin/bash";
  return [shell, "-lc", cmd];
}

/** 对应 parse_command.rs 的 parse_command（阶段二只产出 unknown 形态）。 */
function parse_command(cmd: string): ParsedCommand[] {
  return [{ type: "unknown", command: cmd }];
}

/** 把执行结果整理成回填给模型的文本（类似经典 shell 工具的输出格式）。 */
function format_tool_output(result: ExecResult, timeout_ms: number): string {
  const wall_seconds = (result.duration_ms / 1000).toFixed(3);
  if (result.timed_out) {
    return [
      `Command timed out after ${timeout_ms} ms`,
      `Wall time: ${wall_seconds} seconds`,
      `Output:`,
      result.aggregated_output,
    ].join("\n");
  }
  return [
    `Exit code: ${result.exit_code}`,
    `Wall time: ${wall_seconds} seconds`,
    `Output:`,
    result.aggregated_output,
  ].join("\n");
}

export class ExecCommandHandler implements ToolHandler {
  name(): string {
    return EXEC_COMMAND_TOOL_NAME;
  }

  spec() {
    return create_exec_command_tool();
  }

  async handle(invocation: ToolInvocation): Promise<ToolOutput> {
    const args = parse_arguments<ExecCommandArgs>(invocation.payload.arguments);
    if (typeof args.cmd !== "string" || args.cmd.trim() === "") {
      throw new FunctionCallError("exec_command: 'cmd' must be a non-empty string");
    }

    const turn_id = invocation.turn_context.sub_id;
    const call_id = invocation.call_id;
    const cwd = args.workdir
      ? path.resolve(invocation.turn_context.cwd, args.workdir)
      : invocation.turn_context.cwd;
    const command = build_shell_command(args.cmd);
    const parsed_cmd = parse_command(args.cmd);
    const started_at_ms = Date.now();
    const timeout_ms = typeof args.timeout_ms === "number" ? args.timeout_ms : DEFAULT_TIMEOUT_MS;

    // 1) 审批判定：untrusted 策略下未命中安全命令白名单才询问用户。
    const requirement = approval_requirement(invocation.turn_context.config.approval_policy, command);
    if (requirement.type === "needs_approval") {
      const decision = await request_exec_approval({
        session: invocation.session,
        turn_context: invocation.turn_context,
        call_id,
        command,
        cwd,
        reason: requirement.reason,
        parsed_cmd,
      });
      if (decision.type === "denied") {
        const rejection = decision.rejection === "" ? "denied" : decision.rejection;
        invocation.session.send_event(invocation.turn_context, {
          type: "exec_command_end",
          call_id,
          turn_id,
          completed_at_ms: Date.now(),
          command,
          cwd,
          parsed_cmd,
          source: "agent",
          aggregated_output: "",
          exit_code: -1,
          duration_ms: Date.now() - started_at_ms,
          status: "declined",
        });
        return { body: `Command rejected: ${rejection}`, success: false };
      }
    }

    // 2) 命令开始事件
    invocation.session.send_event(invocation.turn_context, {
      type: "exec_command_begin",
      call_id,
      turn_id,
      started_at_ms,
      command,
      cwd,
      parsed_cmd,
      source: "agent",
    });

    // 3) 执行并把每块输出转成 base64 delta 事件
    const result = await exec({
      command,
      cwd,
      timeout_ms,
      on_output: (stream, chunk) => {
        invocation.session.send_event(invocation.turn_context, {
          type: "exec_command_output_delta",
          call_id,
          stream,
          chunk: chunk.toString("base64"),
        });
      },
    });

    // 4) 命令结束事件
    const status: ExecCommandStatus = result.timed_out
      ? "failed"
      : result.exit_code === 0
        ? "completed"
        : "failed";
    invocation.session.send_event(invocation.turn_context, {
      type: "exec_command_end",
      call_id,
      turn_id,
      completed_at_ms: Date.now(),
      command,
      cwd,
      parsed_cmd,
      source: "agent",
      aggregated_output: result.aggregated_output,
      exit_code: result.exit_code,
      duration_ms: result.duration_ms,
      status,
    });

    return { body: format_tool_output(result, timeout_ms), success: status === "completed" };
  }
}
