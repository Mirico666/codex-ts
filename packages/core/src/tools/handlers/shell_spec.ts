// 对应 codex-rs/core/src/tools/handlers/shell_spec.ts（阶段二子集）。
//
// 原项目 exec_command 是 unified_exec 的 PTY 会话式工具（参数含 tty / yield_time_ms /
// max_output_tokens / shell / login 等）。阶段二简化为「同步执行一个 shell 命令」：
// 保留 cmd / workdir，并新增 timeout_ms 作为超时上限；无 PTY、无 session_id、
// 无 write_stdin，相关能力留待后续阶段补齐。

import type { ResponsesApiTool } from "@codex-ts/codex-api";

export const EXEC_COMMAND_TOOL_NAME = "exec_command";

/** 对应 shell_spec.rs 的 create_exec_command_tool。 */
export function create_exec_command_tool(): ResponsesApiTool {
  return {
    type: "function",
    name: EXEC_COMMAND_TOOL_NAME,
    description:
      "Runs a shell command and returns its output. Commands run in the turn working directory by default; use workdir to change it. " +
      "The command is executed with a login shell (`<shell> -lc <cmd>`).",
    strict: false,
    parameters: {
      type: "object",
      properties: {
        cmd: {
          type: "string",
          description: "Shell command to execute.",
        },
        workdir: {
          type: "string",
          description: "Working directory for the command. Defaults to the turn cwd.",
        },
        timeout_ms: {
          type: "number",
          description: "Maximum time to wait for the command, in milliseconds. Defaults to 30000.",
        },
      },
      required: ["cmd"],
      additionalProperties: false,
    },
  };
}
