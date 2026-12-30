// 对应 codex-rs/cli/src/main.rs（阶段二子集）。
//
// 原项目用 clap 定义 MultitoolCli：无子命令进入交互式 TUI；子命令包含
// exec / review / login / mcp / app-server / resume / fork / ...。
// 阶段二只实现 `exec`（run_main）与 --version / --help；其余子命令与 TUI 在后续阶段加入。
// 参数解析用原生手写实现，替代 clap（减少依赖，便于观察分发逻辑）。

import { pathToFileURL } from "node:url";
import { parse_approval_policy, type ConfigOverrides } from "@codex-ts/core";
import { run_main as run_exec_main, type Cli as ExecCli } from "@codex-ts/exec";
import { DEFAULT_MODEL, type AskForApproval } from "@codex-ts/protocol";

const VERSION = "0.1.0-ts-stage2";

const USAGE = `Codex CLI (TypeScript rewrite — stage 2: tools & execution loop)

Usage:
  codex exec [OPTIONS] [PROMPT]     Run Codex non-interactively
  codex --version                   Show version
  codex --help                      Show this help

Exec options:
  -m, --model <MODEL>               Model slug to use (default: ${DEFAULT_MODEL})
  -a, --ask-for-approval <POLICY>   Approval policy: untrusted | on-request | never
  -c, --config <key=value>          Override a config value (repeatable)
      --json                        Emit events as JSONL

Notes:
  - Interactive TUI is implemented in stage 5; use \`codex exec\` for now.
  - Configuration is read from $CODEX_HOME/config.toml (default: ~/.codex/config.toml).
  - Built-in tools: exec_command (shell) and apply_patch (file edits).`;

/** 阶段二的 exec 子命令参数解析结果。 */
interface ParsedExecArgs {
  cli: ExecCli;
  help: boolean;
}

/** 解析 `codex exec ...` 的参数（对应原 clap 的 ExecCli）。 */
function parse_exec_args(args: string[]): ParsedExecArgs {
  let prompt: string | null = null;
  let model: string | undefined;
  let approval_policy: AskForApproval | undefined;
  let json = false;
  let help = false;
  const raw_overrides: string[] = [];

  let i = 0;
  const take_value = (flag: string): string => {
    const value = args[i + 1];
    if (value === undefined) {
      throw new Error(`option ${flag} requires a value`);
    }
    i += 2;
    return value;
  };

  while (i < args.length) {
    const arg = args[i] as string;
    if (arg === "-h" || arg === "--help") {
      help = true;
      i++;
      continue;
    }
    if (arg === "--json") {
      json = true;
      i++;
      continue;
    }
    if (arg === "-m" || arg === "--model") {
      model = take_value(arg);
      continue;
    }
    if (arg.startsWith("--model=")) {
      model = arg.slice("--model=".length);
      i++;
      continue;
    }
    if (arg === "-a" || arg === "--ask-for-approval") {
      approval_policy = parse_approval_policy(take_value(arg));
      continue;
    }
    if (arg.startsWith("--ask-for-approval=")) {
      approval_policy = parse_approval_policy(arg.slice("--ask-for-approval=".length));
      i++;
      continue;
    }
    if (arg === "-c" || arg === "--config") {
      raw_overrides.push(take_value(arg));
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`unknown option for exec: ${arg}`);
    }
    if (prompt !== null) {
      throw new Error(`unexpected argument: ${arg}`);
    }
    prompt = arg;
    i++;
  }

  const config_overrides: ConfigOverrides = { model, raw_overrides };
  return {
    cli: { prompt, json, approval_policy, config_overrides },
    help,
  };
}

/**
 * 对应 cli/src/main.rs 的 dispatch_cli：
 * 解析顶层参数并路由到对应子命令。返回进程退出码。
 */
export async function dispatch_cli(argv: string[]): Promise<number> {
  if (argv.length === 0) {
    console.error(USAGE);
    return 1;
  }

  const first = argv[0];

  switch (first) {
    case "--version":
    case "-V":
      console.log(`codex ${VERSION}`);
      return 0;

    case "--help":
    case "-h":
      console.log(USAGE);
      return 0;

    // 原项目 exec 的可见别名为 `e`。
    case "exec":
    case "e": {
      const parsed = parse_exec_args(argv.slice(1));
      if (parsed.help) {
        console.log(USAGE);
        return 0;
      }
      return run_exec_main(parsed.cli);
    }

    default:
      console.error(
        `codex: "${first}" is not implemented in stage 2 (only \`exec\` is available; interactive TUI arrives in stage 5)`,
      );
      return 1;
  }
}

/** 对应 cli/src/main.rs 的 main：捕获错误并转换为退出码。 */
export async function main(argv: string[]): Promise<number> {
  try {
    return await dispatch_cli(argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${message}`);
    return 1;
  }
}

// 仅当本文件作为入口直接执行时才运行 main（方便测试直接 import）。
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}
