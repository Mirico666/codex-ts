// 对应 codex-rs/exec/src/lib.rs（阶段二子集）。
//
// 原项目 codex exec 的 run_main 步骤：
//   1. 解析 Cli 与 config 覆盖（launch flags / conversation options / shared 选项）
//   2. 加载 Config（ConfigBuilder），初始化鉴权、模型目录等
//   3. 启动线程（当前版本通过 app-server 客户端发送 thread/start）
//   4. 创建 EventProcessor（human / jsonl），提交用户输入
//   5. 循环读取事件直到 TurnComplete，返回退出码
// 阶段二：直接使用 core 的 ThreadManager（不经过 app-server，阶段七再接入），
// 并新增审批交互：处理器收到 ExecApprovalRequest 后通过 thread.submit(Op::ExecApproval)
// 把 ReviewDecision 交回会话。

import {
  load_config,
  ThreadManager,
  type Config,
  type ConfigOverrides,
} from "@codex-ts/core";
import type { AskForApproval, UserInput } from "@codex-ts/protocol";
import type { ApprovalSubmitter, EventProcessor } from "./event_processor";
import { EventProcessorWithHumanOutput } from "./event_processor_with_human_output";
import { EventProcessorWithJsonOutput } from "./event_processor_with_jsonl_output";

/** 对应 exec crate 的 Cli（阶段二子集，字段名保持 Rust 风格）。 */
export interface Cli {
  /** 位置参数 PROMPT；缺省时从 stdin 读取。 */
  prompt: string | null;
  /** `--json`：以 JSONL 输出事件。 */
  json: boolean;
  /** 对应 `-a/--ask-for-approval`：命令执行审批策略。 */
  approval_policy?: AskForApproval;
  /** 对应 CliConfigOverrides（-m 与 -c key=value 都汇入其中）。 */
  config_overrides: ConfigOverrides;
}

/** 读取管道输入（当没有提供 prompt 位置参数时使用）。 */
async function read_prompt_from_stdin(): Promise<string> {
  if (process.stdin.isTTY) {
    return "";
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * 对应 exec/src/lib.rs 的 run_main。
 * 返回进程退出码：0 成功，1 失败。
 */
export async function run_main(cli: Cli): Promise<number> {
  const overrides: ConfigOverrides = {
    ...cli.config_overrides,
    ...(cli.approval_policy ? { approval_policy: cli.approval_policy } : {}),
  };
  const config: Config = await load_config(overrides, process.cwd());

  const prompt = (cli.prompt ?? (await read_prompt_from_stdin())).trim();
  if (prompt === "") {
    throw new Error(
      "No prompt provided. Pass a prompt argument (codex exec \"...\") or pipe text on stdin.",
    );
  }

  const thread_manager = ThreadManager.new(config);
  const thread = await thread_manager.start_thread();

  // 对应原项目前端向会话提交 Op::ExecApproval 的通道。
  const submit_approval: ApprovalSubmitter = async (approval_id, decision) => {
    await thread.submit({ type: "exec_approval", id: approval_id, decision });
  };

  const processor: EventProcessor = cli.json
    ? new EventProcessorWithJsonOutput({ submit_approval })
    : new EventProcessorWithHumanOutput({
        submit_approval,
        interactive: Boolean(process.stdin.isTTY),
      });

  const input: UserInput[] = [{ type: "text", text: prompt }];
  await thread.submit_turn_input(input);

  let exit_code = 0;
  for (;;) {
    const event = await thread.next_event();
    if (event === null) {
      break;
    }
    await processor.process_event(event.msg);
    if (event.msg.type === "turn_complete") {
      if (event.msg.error) {
        exit_code = 1;
      }
      break;
    }
  }

  await thread.shutdown_and_wait();
  return exit_code;
}
