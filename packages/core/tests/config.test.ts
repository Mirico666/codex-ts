import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { find_codex_home, load_config, parse_approval_policy } from "../src/config";
import { parse_toml } from "../src/utils/toml";

async function temp_codex_home(config_toml?: string): Promise<{ dir: string; restore: () => Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-ts-test-"));
  if (config_toml !== undefined) {
    await fs.writeFile(path.join(dir, "config.toml"), config_toml, "utf8");
  }
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = dir;
  return {
    dir,
    restore: async () => {
      if (previous === undefined) {
        delete process.env.CODEX_HOME;
      } else {
        process.env.CODEX_HOME = previous;
      }
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

test("parse_toml 支持表头、嵌套键、字符串、数组与注释", () => {
  const table = parse_toml(`
# comment
model = "gpt-test" # inline comment
count = 3
flag = true
items = ["a", "b"]

[model_providers.local]
base_url = "http://127.0.0.1:9/v1"
`);
  assert.equal(table.model, "gpt-test");
  assert.equal(table.count, 3);
  assert.equal(table.flag, true);
  assert.deepEqual(table.items, ["a", "b"]);
  const providers = table.model_providers as Record<string, Record<string, unknown>>;
  assert.equal(providers.local?.base_url, "http://127.0.0.1:9/v1");
});

test("load_config 读取 config.toml 并叠加 -c 覆盖", async (t) => {
  const home = await temp_codex_home(`
model = "gpt-from-file"
model_provider = "local"
base_instructions = "from file"

[model_providers.local]
name = "Local"
base_url = "http://127.0.0.1:9000/v1"
env_key = "LOCAL_API_KEY"
wire_api = "responses"
`);
  t.after(() => home.restore());

  const config = await load_config();
  assert.equal(config.codex_home, home.dir);
  assert.equal(config.model, "gpt-from-file");
  assert.equal(config.model_provider_id, "local");
  assert.equal(config.base_instructions, "from file");
  assert.equal(config.model_providers.local?.base_url, "http://127.0.0.1:9000/v1");
  assert.equal(config.model_providers.local?.env_key, "LOCAL_API_KEY");
  // 内置 openai provider 仍然存在。
  assert.equal(config.model_providers.openai?.base_url, "https://api.openai.com/v1");

  const overridden = await load_config({
    model: "gpt-from-cli",
    raw_overrides: [
      "model_provider=openai",
      "model_providers.openai.base_url=http://127.0.0.1:8000/v1",
      "base_instructions=bare string rules",
    ],
  });
  assert.equal(overridden.model, "gpt-from-cli");
  assert.equal(overridden.model_provider_id, "openai");
  assert.equal(overridden.model_providers.openai?.base_url, "http://127.0.0.1:8000/v1");
  assert.equal(overridden.base_instructions, "bare string rules");
});

test("load_config 在没有 config.toml 时使用内置默认值", async (t) => {
  const home = await temp_codex_home();
  t.after(() => home.restore());

  const config = await load_config();
  assert.equal(config.model, null);
  assert.equal(config.model_provider_id, "openai");
  assert.equal(config.model_providers.openai?.env_key, "OPENAI_API_KEY");
  assert.equal(config.approval_policy, "on-request");
  assert.equal(find_codex_home(), home.dir);
});

test("load_config：approval_policy 支持 config.toml / 显式覆盖 / -c 覆盖", async (t) => {
  const home = await temp_codex_home(`approval_policy = "untrusted"\n`);
  t.after(() => home.restore());

  const from_file = await load_config();
  assert.equal(from_file.approval_policy, "untrusted");

  const explicit = await load_config({ approval_policy: "never" });
  assert.equal(explicit.approval_policy, "never");

  const via_raw = await load_config({ raw_overrides: ["approval_policy=on_request"] });
  assert.equal(via_raw.approval_policy, "on-request");

  assert.equal(parse_approval_policy("on-failure"), "on-request");
  assert.throws(() => parse_approval_policy("bogus"), /invalid approval_policy/);
});
