// 阶段二端到端演示（非原项目代码）：
// 启动脚本化 Mock Responses API -> 启动 codex-ts CLI 子进程（human / json 两种输出）-> 关闭服务器。
//
// 脚本模拟模型的工具调用闭环：
//   第 1 轮（输入最后一条是 user 消息）：返回 exec_command 的 function_call
//   第 2 轮（输入最后一条是 function_call_output）：返回最终文本
//
// 运行：pnpm demo

import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { start_mock_server } from "./mock-responses-server.ts";

const repo_root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli_entry = path.join(repo_root, "packages/cli/src/main.ts");

function run_cli(args: string[]): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", cli_entry, ...args], {
      cwd: repo_root,
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

const server = await start_mock_server({
  script: (request) => {
    const input = (request as { input?: Array<{ type?: string }> }).input ?? [];
    const last = input[input.length - 1];
    if (last?.type === "function_call_output") {
      return { text: "Done. The command finished successfully." };
    }
    return {
      tool_calls: [
        {
          name: "exec_command",
          arguments: JSON.stringify({ cmd: "echo hello from exec_command" }),
          call_id: "call_demo_1",
        },
      ],
    };
  },
});
console.log(`[demo] mock Responses API: ${server.url}/v1`);

const provider_args = [
  "-c",
  "model_provider=local",
  "-c",
  `model_providers.local.base_url=${server.url}/v1`,
  "-c",
  "model_providers.local.wire_api=responses",
];

console.log("\n[demo] $ codex exec <prompt>            # 人类可读输出（含 exec_command 工具闭环）");
const code1 = await run_cli(["exec", ...provider_args, "运行 echo 命令"]);
console.log(`[demo] exit code = ${code1}`);

console.log("\n[demo] $ codex exec --json <prompt>     # JSONL 事件输出（含 exec_command_* 事件）");
const code2 = await run_cli(["exec", "--json", ...provider_args, "hello codex"]);
console.log(`[demo] exit code = ${code2}`);

await server.close();
console.log(`\n[demo] 收到 ${server.requests.length} 次模型请求，演示结束。`);
process.exitCode = code1 === 0 && code2 === 0 ? 0 : 1;
