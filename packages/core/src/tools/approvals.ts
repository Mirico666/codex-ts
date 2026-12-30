// 对应 codex-rs/core/src/tools/approvals.rs 与 codex-rs/execpolicy（阶段二最小版）。
//
// 原项目的审批判定由 execpolicy 规则引擎（allow/deny 前缀规则 + 修订）完成，
// approvals.rs 负责发起审批请求并等待 ReviewDecision。
// 阶段二简化为静态安全命令白名单：
//   - approval_policy = "untrusted" 时，未命中白名单的命令触发 ExecApprovalRequest；
//   - "on-request" / "never" 在阶段二（无沙箱）下直接放行；
//   - 白名单只做「单条只读命令」的粗粒度判断，不处理管道/重定向/子命令。

import type { AskForApproval, ParsedCommand, ReviewDecision } from "@codex-ts/protocol";
import type { Session } from "../session/session";
import type { TurnContext } from "../session/turn_context";

/** 对应 tools/sandboxing.rs 的 ExecApprovalRequirement（简化）。 */
export type ExecApprovalRequirement =
  | { type: "skip"; reason: string }
  | { type: "needs_approval"; reason: string };

/** untrusted 策略下允许直接执行的只读命令。 */
const SAFE_COMMANDS = new Set([
  "ls",
  "cat",
  "pwd",
  "echo",
  "head",
  "tail",
  "wc",
  "rg",
  "grep",
  "find",
  "date",
  "which",
  "whoami",
  "sort",
  "uniq",
  "diff",
  "stat",
  "file",
  "du",
  "df",
  "tree",
]);

/** git 的只读子命令。 */
const SAFE_GIT_SUBCOMMANDS = new Set([
  "status",
  "log",
  "diff",
  "show",
  "branch",
  "rev-parse",
  "remote",
  "blame",
  "describe",
]);

/** 出现这些字符时视为复合命令/重定向，一律不走白名单。 */
const SHELL_METACHARACTERS = /[;&|><`$()]/;

/**
 * 简化版「执行策略」判断：command 为 argv（shell 包装后的最后一项是脚本）。
 * 只认可单条、无重定向、无命令替换的只读命令。
 */
export function is_safe_command(command: string[]): boolean {
  const script = command[command.length - 1] ?? "";
  const trimmed = script.trim();
  if (trimmed === "" || SHELL_METACHARACTERS.test(trimmed)) {
    return false;
  }
  const tokens = trimmed.split(/\s+/);
  const base = tokens[0] as string;
  if (base === "git") {
    const sub = tokens[1];
    return sub !== undefined && SAFE_GIT_SUBCOMMANDS.has(sub);
  }
  return SAFE_COMMANDS.has(base);
}

/**
 * 对应 sandboxing.rs 中决定是否需要审批的逻辑。
 * 阶段二尚未接入沙箱，因此「需要审批」只由 approval_policy=untrusted + 非白名单命令触发。
 */
export function approval_requirement(
  policy: AskForApproval,
  command: string[],
): ExecApprovalRequirement {
  if (policy === "untrusted" && !is_safe_command(command)) {
    return {
      type: "needs_approval",
      reason: "Command requires approval under the untrusted approval policy.",
    };
  }
  return { type: "skip", reason: "Command is allowed by the active approval policy." };
}

export interface ExecApprovalRequestArgs {
  session: Session;
  turn_context: TurnContext;
  call_id: string;
  command: string[];
  cwd: string;
  reason?: string;
  parsed_cmd: ParsedCommand[];
}

/**
 * 对应 approvals.rs 中发起 ExecApprovalRequest 并等待决策的流程。
 * 实际等待逻辑在 Session.request_exec_approval：发事件 + 等待 Op::ExecApproval。
 */
export async function request_exec_approval(args: ExecApprovalRequestArgs): Promise<ReviewDecision> {
  return await args.session.request_exec_approval({
    call_id: args.call_id,
    turn_id: args.turn_context.sub_id,
    command: args.command,
    cwd: args.cwd,
    reason: args.reason,
    parsed_cmd: args.parsed_cmd,
  });
}
