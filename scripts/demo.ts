// 阶段一端到端演示（非原项目代码）：
// 启动本地 Mock Responses API -> 启动 codex-ts CLI 子进程（human / json 两种输出）-> 关闭服务器。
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

const server = await start_mock_server();
console.log(`[demo] mock Responses API: ${server.url}/v1`);

const provider_args = [
  "-c",
  "model_provider=local",
  "-c",
  `model_providers.local.base_url=${server.url}/v1`,
  "-c",
  "model_providers.local.wire_api=responses",
];

console.log("\n[demo] $ codex exec <prompt>            # 人类可读输出");
const code1 = await run_cli(["exec", ...provider_args, "用一句话介绍 Codex 的职责"]);
console.log(`[demo] exit code = ${code1}`);

console.log("\n[demo] $ codex exec --json <prompt>     # JSONL 事件输出");
const code2 = await run_cli(["exec", "--json", ...provider_args, "hello codex"]);
console.log(`[demo] exit code = ${code2}`);

await server.close();
console.log(`\n[demo] 收到 ${server.requests.length} 次模型请求，演示结束。`);
process.exitCode = code1 === 0 && code2 === 0 ? 0 : 1;
