// 对应原项目使用的 Rust `toml` crate —— 这里只实现阶段一配置所需的 TOML 子集：
//   - 注释（# 开头或行尾）
//   - 表头 [section] / [a.b]
//   - 键值 key = value（key 可含点路径）
//   - 字符串（"..." 基本字符串 / '...' 字面字符串）、布尔、数字、内联数组
// 不支持多行字符串、表数组 [[x]]、日期时间等；遇到不支持语法会抛出明确错误。
// 放置于 utils/ 下是因为原项目直接用外部 toml crate，并无同名源文件。

export type TomlValue = string | number | boolean | TomlValue[] | TomlTable;
export interface TomlTable {
  [key: string]: TomlValue;
}

class TomlParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TomlParseError";
  }
}

function strip_comment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\" && inDouble) {
      i++;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === "#" && !inDouble && !inSingle) {
      return line.slice(0, i);
    }
  }
  return line;
}

function split_top_level(text: string, separator: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (ch === "\\" && inDouble) {
      current += ch + (text[i + 1] ?? "");
      i++;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (!inDouble && !inSingle) {
      if (ch === "[" || ch === "{") depth++;
      if (ch === "]" || ch === "}") depth--;
      if (ch === separator && depth === 0) {
        parts.push(current);
        current = "";
        continue;
      }
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

function parse_value(raw: string): TomlValue {
  const value = raw.trim();
  if (value === "") {
    throw new TomlParseError("missing value");
  }
  if (value.startsWith('"')) {
    if (!value.endsWith('"') || value.length < 2) {
      throw new TomlParseError(`unterminated string: ${value}`);
    }
    const inner = value.slice(1, -1);
    try {
      return JSON.parse(`"${inner}"`) as string;
    } catch {
      // 回退：处理 TOML 与 JSON 差异较小的简单转义
      return inner.replace(/\\"/g, '"').replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\\\/g, "\\");
    }
  }
  if (value.startsWith("'")) {
    if (!value.endsWith("'") || value.length < 2) {
      throw new TomlParseError(`unterminated literal string: ${value}`);
    }
    return value.slice(1, -1);
  }
  if (value === "true") return true;
  if (value === "false") return false;
  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    if (inner === "") return [];
    return split_top_level(inner, ",")
      .map((part) => part.trim())
      .filter((part) => part !== "")
      .map(parse_value);
  }
  if (/^[+-]?\d+$/.test(value)) return Number.parseInt(value, 10);
  if (/^[+-]?(\d+\.\d*|\.\d+)([eE][+-]?\d+)?$/.test(value)) return Number.parseFloat(value);
  throw new TomlParseError(`unsupported TOML value: ${value}`);
}

function set_path(table: TomlTable, path: string[], value: TomlValue): void {
  let current = table;
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i] as string;
    const existing = current[key];
    if (existing === undefined) {
      const next: TomlTable = {};
      current[key] = next;
      current = next;
    } else if (typeof existing === "object" && !Array.isArray(existing)) {
      current = existing as TomlTable;
    } else {
      throw new TomlParseError(`cannot redefine ${path.slice(0, i + 1).join(".")} as table`);
    }
  }
  current[path[path.length - 1] as string] = value;
}

function split_key(raw: string): string[] {
  return split_top_level(raw, ".").map((part) => {
    const trimmed = part.trim();
    if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
      return trimmed.slice(1, -1);
    }
    if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) {
      throw new TomlParseError(`invalid key: ${trimmed}`);
    }
    return trimmed;
  });
}

/** 解析 TOML 文本为普通对象。 */
export function parse_toml(text: string): TomlTable {
  const root: TomlTable = {};
  let current: TomlTable = root;

  const lines = text.split(/\r?\n/);
  for (let line_no = 0; line_no < lines.length; line_no++) {
    const line = strip_comment(lines[line_no] as string).trim();
    if (line === "") {
      continue;
    }
    if (line.startsWith("[")) {
      if (!line.endsWith("]") || line.startsWith("[[")) {
        throw new TomlParseError(`line ${line_no + 1}: unsupported table header: ${line}`);
      }
      const path = split_key(line.slice(1, -1));
      if (path.length === 0) {
        throw new TomlParseError(`line ${line_no + 1}: empty table header`);
      }
      const parent_path = path.slice(0, -1);
      const leaf = path[path.length - 1] as string;
      let parent: TomlTable = root;
      for (const key of parent_path) {
        const existing = parent[key];
        if (existing === undefined) {
          const next: TomlTable = {};
          parent[key] = next;
          parent = next;
        } else if (typeof existing === "object" && !Array.isArray(existing)) {
          parent = existing as TomlTable;
        } else {
          throw new TomlParseError(`line ${line_no + 1}: ${key} is not a table`);
        }
      }
      const existing = parent[leaf];
      if (existing === undefined) {
        const next: TomlTable = {};
        parent[leaf] = next;
        current = next;
      } else if (typeof existing === "object" && !Array.isArray(existing)) {
        current = existing as TomlTable;
      } else {
        throw new TomlParseError(`line ${line_no + 1}: ${leaf} already defined as non-table`);
      }
      continue;
    }

    const eq = split_top_level(line, "=");
    if (eq.length !== 2) {
      throw new TomlParseError(`line ${line_no + 1}: expected key = value: ${line}`);
    }
    const path = split_key((eq[0] as string).trim());
    const value = parse_value(eq[1] as string);
    set_path(current, path, value);
  }
  return root;
}

/** 解析单个 `-c key=value` 中的 value（对应原项目按 TOML 解析 override 值）。 */
export function parse_toml_value(raw: string): TomlValue {
  const table = parse_toml(`value = ${raw}`);
  return table.value as TomlValue;
}
