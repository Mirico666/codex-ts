// 对应 codex-rs/core/src/config/mod.rs（以及 codex-rs/config crate 的加载逻辑）。
//
// 原项目配置来源分层：默认值 < ~/.codex/config.toml < profile / 命令行 -c 覆盖。
// 阶段一实现最小版本：
//   - CODEX_HOME（默认 ~/.codex）读取 config.toml
//   - 命令行 ConfigOverrides（model / model_provider / base_instructions / raw -c）
//   - 内置 openai provider（base_url / env_key / wire_api=responses）
// 其它字段（approval_policy、sandbox_mode、mcp_servers 等）在后续阶段按需加入。

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AskForApproval } from "@codex-ts/protocol";
import { parse_toml, parse_toml_value, type TomlTable, type TomlValue } from "./utils/toml";

/** 对应 model-provider-info crate 的 ModelProviderInfo（阶段一子集）。 */
export interface ModelProviderInfo {
  name?: string;
  base_url?: string;
  env_key?: string;
  wire_api?: "responses";
}

/** 对应 core/src/config/mod.rs 的 Config（阶段二子集，字段名保持 Rust 命名）。 */
export interface Config {
  codex_home: string;
  cwd: string;
  model: string | null;
  model_provider_id: string;
  model_providers: Record<string, ModelProviderInfo>;
  base_instructions: string | null;
  /** 对应 Config::approval_policy：命令执行审批策略（阶段二引入）。 */
  approval_policy: AskForApproval;
}

/** 对应 core/src/config/mod.rs 的 ConfigOverrides（阶段二子集）。 */
export interface ConfigOverrides {
  model?: string;
  model_provider?: string;
  cwd?: string;
  base_instructions?: string;
  /** 对应 `-a/--ask-for-approval` 与配置项 approval_policy。 */
  approval_policy?: AskForApproval;
  /** 对应命令行 `-c key=value` 的原始覆盖串。 */
  raw_overrides?: string[];
}

export const DEFAULT_PROVIDER_ID = "openai";

/** 对应 protocol.rs 的 AskForApproval 解析（kebab-case，兼容 on_request / on-failure 写法）。 */
export function parse_approval_policy(value: string): AskForApproval {
  switch (value) {
    case "untrusted":
      return "untrusted";
    case "on-request":
    case "on_request":
    case "on-failure":
      return "on-request";
    case "never":
      return "never";
    default:
      throw new Error(`invalid approval_policy: ${value}`);
  }
}

/** 对应 model-provider-info 中 OpenAI 内置 provider 的默认值。 */
function builtin_model_providers(): Record<string, ModelProviderInfo> {
  return {
    openai: {
      name: "OpenAI",
      base_url: "https://api.openai.com/v1",
      env_key: "OPENAI_API_KEY",
      wire_api: "responses",
    },
  };
}

/**
 * 对应 core/src/config/mod.rs 的 find_codex_home。
 * 原项目返回 Option<PathBuf>（目录可能不存在）；阶段一直接返回路径字符串并由调用方读取时容错。
 */
export function find_codex_home(): string {
  const env = process.env.CODEX_HOME;
  if (env && env.trim() !== "") {
    return env;
  }
  return path.join(os.homedir(), ".codex");
}

function is_table(value: TomlValue | undefined): value is TomlTable {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 把嵌套 -c key=value 覆盖写入配置表。 */
function apply_raw_overrides(target: TomlTable, raw_overrides: string[]): void {
  for (const raw of raw_overrides) {
    const eq = raw.indexOf("=");
    if (eq <= 0) {
      throw new Error(`invalid -c override (expected key=value): ${raw}`);
    }
    const key_path = raw.slice(0, eq).trim().split(".").map((part) => part.trim()).filter(Boolean);
    if (key_path.length === 0) {
      throw new Error(`invalid -c override key: ${raw}`);
    }
    // 原项目规则：先尝试按 TOML 解析；失败则去掉首尾引号当作裸字符串。
    // 这样 `-c model_provider=local` 与 `-c model_provider="local"` 都可用。
    const raw_value = raw.slice(eq + 1).trim();
    let value: TomlValue;
    try {
      value = parse_toml_value(raw_value);
    } catch {
      value = raw_value.replace(/^["']|["']$/g, "");
    }
    let current = target;
    for (let i = 0; i < key_path.length - 1; i++) {
      const key = key_path[i] as string;
      if (!is_table(current[key])) {
        current[key] = {};
      }
      current = current[key] as TomlTable;
    }
    current[key_path[key_path.length - 1] as string] = value;
  }
}

function string_field(table: TomlTable, key: string): string | null {
  const value = table[key];
  return typeof value === "string" ? value : null;
}

function merge_model_providers(table: TomlTable): Record<string, ModelProviderInfo> {
  const providers = builtin_model_providers();
  const custom = table.model_providers;
  if (!is_table(custom)) {
    return providers;
  }
  for (const [id, value] of Object.entries(custom)) {
    if (!is_table(value)) {
      continue;
    }
    const base = providers[id] ?? {};
    const merged: ModelProviderInfo = { ...base };
    if (typeof value.name === "string") merged.name = value.name;
    if (typeof value.base_url === "string") merged.base_url = value.base_url;
    if (typeof value.env_key === "string") merged.env_key = value.env_key;
    if (value.wire_api === "responses") merged.wire_api = "responses";
    providers[id] = merged;
  }
  return providers;
}

/**
 * 对应 ConfigBuilder::build / load_config：
 * 读取 `$CODEX_HOME/config.toml`，叠加命令行覆盖，返回最终 Config。
 */
export async function load_config(
  overrides: ConfigOverrides = {},
  cwd: string = process.cwd(),
): Promise<Config> {
  const codex_home = find_codex_home();
  const config_path = path.join(codex_home, "config.toml");

  let table: TomlTable = {};
  try {
    const text = await fs.readFile(config_path, "utf8");
    table = parse_toml(text);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      throw err;
    }
  }

  // 命令行 -c 覆盖优先级高于 config.toml。
  apply_raw_overrides(table, overrides.raw_overrides ?? []);

  const model = overrides.model ?? string_field(table, "model");
  const model_provider_id =
    overrides.model_provider ?? string_field(table, "model_provider") ?? DEFAULT_PROVIDER_ID;
  const base_instructions =
    overrides.base_instructions ?? string_field(table, "base_instructions");
  const approval_policy = parse_approval_policy(
    overrides.approval_policy ?? string_field(table, "approval_policy") ?? "on-request",
  );
  const configured_cwd = overrides.cwd ?? string_field(table, "cwd");
  const resolved_cwd = configured_cwd
    ? path.resolve(cwd, configured_cwd)
    : path.resolve(cwd);

  const model_providers = merge_model_providers(table);
  if (!(model_provider_id in model_providers)) {
    throw new Error(`model provider not found: ${model_provider_id}`);
  }

  return {
    codex_home,
    cwd: resolved_cwd,
    model,
    model_provider_id,
    model_providers,
    base_instructions,
    approval_policy,
  };
}
