import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { start_mock_server } from "../../../scripts/mock-responses-server.ts";
import { main } from "../src/main";

interface CapturedOutput {
  code: number;
  stdout: string;
  stderr: string;
}

async function capture_output(fn: () => Promise<number>): Promise<CapturedOutput> {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = process.stdout as unknown as { write: (chunk: string | Uint8Array) => boolean };
  const stderr = process.stderr as unknown as { write: (chunk: string | Uint8Array) => boolean };
  const original_stdout = stdout.write.bind(process.stdout);
  const original_stderr = stderr.write.bind(process.stderr);
  stdout.write = (chunk) => {
    out.push(String(chunk));
    return true;
  };
  stderr.write = (chunk) => {
    err.push(String(chunk));
    return true;
  };
  try {
    const code = await fn();
    return { code, stdout: out.join(""), stderr: err.join("") };
  } finally {
    stdout.write = original_stdout;
    stderr.write = original_stderr;
  }
}

async function with_empty_codex_home<T>(fn: () => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-ts-cli-test-"));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = dir;
  try {
    return await fn();
  } finally {
    if (previous === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previous;
    }
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function provider_args(base_url: string): string[] {
  return [
    "-c",
    "model_provider=local",
    "-c",
    `model_providers.local.base_url=${base_url}`,
    "-c",
    "model_providers.local.wire_api=responses",
  ];
}

test("codex --version 与 --help", async () => {
  const version = await capture_output(() => main(["--version"]));
  assert.equal(version.code, 0);
  assert.match(version.stdout, /^codex 0\.1\.0-ts-stage2/);

  const help = await capture_output(() => main(["--help"]));
  assert.equal(help.code, 0);
  assert.match(help.stdout, /codex exec/);
});

test("codex 未实现子命令给出阶段提示并返回 1", async () => {
  const result = await capture_output(() => main(["login"]));
  assert.equal(result.code, 1);
  assert.match(result.stderr, /not implemented in stage 2/);
});

test("codex exec <prompt>：人类可读流式输出", async (t) => {
  const server = await start_mock_server({ response_text: () => "Mock reply!" });
  t.after(() => server.close());

  await with_empty_codex_home(async () => {
    const result = await capture_output(() =>
      main(["exec", ...provider_args(`${server.url}/v1`), "你好"]),
    );
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout.trim(), "Mock reply!");
    assert.equal(result.stderr, "");
  });
});

test("codex exec --json：输出 JSONL 事件，可解析出 turn_complete", async (t) => {
  const server = await start_mock_server({ response_text: () => "json reply" });
  t.after(() => server.close());

  await with_empty_codex_home(async () => {
    const result = await capture_output(() =>
      main(["exec", "--json", ...provider_args(`${server.url}/v1`), "hi"]),
    );
    assert.equal(result.code, 0, result.stderr);
    const lines = result.stdout.trim().split("\n");
    const events = lines.map((line) => JSON.parse(line) as { type: string; last_agent_message?: string | null });
    assert.equal(events[0]?.type, "session_configured");
    const complete = events.find((event) => event.type === "turn_complete");
    assert.equal(complete?.last_agent_message, "json reply");
  });
});

test("codex exec：工具调用闭环在人类可读模式下展示命令与输出", async (t) => {
  const server = await start_mock_server({
    script: [
      {
        tool_calls: [
          {
            name: "exec_command",
            arguments: JSON.stringify({ cmd: "echo cli-tool" }),
            call_id: "call_cli_1",
          },
        ],
      },
      { text: "CLI tool done." },
    ],
  });
  t.after(() => server.close());

  await with_empty_codex_home(async () => {
    const result = await capture_output(() =>
      main(["exec", ...provider_args(`${server.url}/v1`), "run tool"]),
    );
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /\$ echo cli-tool/);
    assert.match(result.stdout, /cli-tool/);
    assert.match(result.stdout, /CLI tool done\./);
  });
});

test("codex exec --json -a untrusted：审批请求由非交互前端自动拒绝", async (t) => {
  const server = await start_mock_server({
    script: [
      {
        tool_calls: [
          {
            name: "exec_command",
            arguments: JSON.stringify({ cmd: "touch nope.txt" }),
            call_id: "call_cli_deny",
          },
        ],
      },
      { text: "done" },
    ],
  });
  t.after(() => server.close());

  await with_empty_codex_home(async () => {
    const result = await capture_output(() =>
      main(["exec", "--json", "-a", "untrusted", ...provider_args(`${server.url}/v1`), "run"]),
    );
    assert.equal(result.code, 0, result.stderr);
    const events = result.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; status?: string; call_id?: string });
    const approval = events.find((event) => event.type === "exec_approval_request");
    assert.equal(approval?.call_id, "call_cli_deny");
    const end = events.find((event) => event.type === "exec_command_end");
    assert.equal(end?.status, "declined");
    const complete = events.find((event) => event.type === "turn_complete");
    assert.ok(complete);
  });
});
