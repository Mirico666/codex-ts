import assert from "node:assert/strict";
import { test } from "node:test";
import { aggregate_output, exec } from "../src/index";

const BASH = "bash";

test("exec：采集 stdout/stderr 与退出码", async () => {
  const result = await exec({
    command: [BASH, "-lc", "echo stdout-line; echo stderr-line >&2; exit 3"],
    cwd: process.cwd(),
  });
  assert.equal(result.exit_code, 3);
  assert.equal(result.timed_out, false);
  assert.match(result.stdout, /stdout-line/);
  assert.match(result.stderr, /stderr-line/);
  assert.equal(result.aggregated_output, aggregate_output(result.stdout, result.stderr));
  assert.ok(result.duration_ms >= 0);
});

test("exec：流式回调 + 输出字节上限截断", async () => {
  const chunks: Array<{ stream: "stdout" | "stderr"; text: string }> = [];
  const result = await exec({
    command: [BASH, "-lc", "for i in 1 2 3 4 5 6 7 8 9 10; do echo line-$i; done"],
    cwd: process.cwd(),
    max_output_bytes: 16,
    on_output: (stream, chunk) => chunks.push({ stream, text: chunk.toString("utf8") }),
  });
  assert.equal(result.exit_code, 0);
  assert.ok(chunks.length > 0);
  // 保留 16 字节后停止追加：内容被截断到上限以内。
  assert.ok(Buffer.byteLength(result.stdout, "utf8") <= 16);
  assert.match(result.stdout, /^line-1/);
});

test("exec：超时终止进程组并标记 timed_out", async () => {
  const result = await exec({
    command: [BASH, "-lc", "sleep 5"],
    cwd: process.cwd(),
    timeout_ms: 200,
  });
  assert.equal(result.timed_out, true);
  assert.notEqual(result.exit_code, 0);
  assert.ok(result.duration_ms < 4000);
});
