// 对应 codex-rs/exec/src/lib.rs（阶段一子集）。
//
// 原项目 codex exec 的 run_main 步骤：
//   1. 解析 Cli 与 config 覆盖（launch flags / conversation options / shared 选项）
//   2. 加载 Config（ConfigBuilder），初始化鉴权、模型目录等
//   3. 启动线程（当前版本通过 app-server 客户端发送 thread/start）
//   4. 创建 EventProcessor（human / jsonl），提交用户输入
//   5. 循环读取事件直到 TurnComplete，返回退出码
// 阶段一简化为：直接使用 core 的 ThreadManager（不经过 app-server 协议层，阶段七再接入），
// 读取 EventMsg 事件流直到 TurnComplete。

import {
  load_config,
  ThreadManager,
  type Config,
  type ConfigOverrides,
} from "@codex-ts/core";
import type { UserInput } from "@codex-ts/protocol";
import type { EventProcessor } from "./event_processor";
import { EventProcessorWithHumanOutput } from "./event_processor_with_human_output";
import { EventProcessorWithJsonOutput } from "./event_processor_with_jsonl_output";

/** 对应 exec crate 的 Cli（阶段一子集，字段名保持 Rust 风格）。 */
export interface Cli {
  /** 位置参数 PROMPT；缺省时从 stdin 读取。 */
  prompt: string | null;
  /** `--json`：以 JSONL 输出事件。 */
  json: boolean;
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
  const config: Config = await load_config(cli.config_overrides, process.cwd());

  const prompt = (cli.prompt ?? (await read_prompt_from_stdin())).trim();
  if (prompt === "") {
    throw new Error(
      "No prompt provided. Pass a prompt argument (codex exec \"...\") or pipe text on stdin.",
    );
  }

  const processor: EventProcessor = cli.json
    ? new EventProcessorWithJsonOutput()
    : new EventProcessorWithHumanOutput();

  const thread_manager = ThreadManager.new(config);
  const thread = await thread_manager.start_thread();

  const input: UserInput[] = [{ type: "text", text: prompt }];
  await thread.submit_turn_input(input);

  let exit_code = 0;
  for (;;) {
    const event = await thread.next_event();
    if (event === null) {
      break;
    }
    processor.process_event(event.msg);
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
