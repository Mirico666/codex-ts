// 对应 codex-rs/apply-patch/src/parser.rs（阶段二子集）。
//
// 原项目解析 OpenAI 的「*** Begin Patch」补丁格式：
//   *** Begin Patch
//   *** Add File: <path>
//   +<line>...
//   *** Delete File: <path>
//   *** Update File: <path>
//   *** Move to: <path>
//   @@ <optional context>
//    <context line>
//   -<removed line>
//   +<added line>
//   *** End of File
//   *** End Patch
// 阶段二保持数据模型与解析结果（Hunk / UpdateFileChunk）与原项目一致，
// 省略了 environment_id、lenient 模式等扩展。

export class ParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParseError";
  }
}

/** 对应 parser.rs 的 Hunk 枚举。 */
export type Hunk =
  | { type: "add_file"; path: string; contents: string }
  | { type: "delete_file"; path: string }
  | {
      type: "update_file";
      path: string;
      move_path?: string;
      chunks: UpdateFileChunk[];
    };

/** 对应 parser.rs 的 UpdateFileChunk。 */
export interface UpdateFileChunk {
  /** `@@ <context>` 中的定位上下文（类/函数声明等）。 */
  change_context?: string;
  /** 期望在文件中找到的旧行。 */
  old_lines: string[];
  /** 用它替换旧行的新行。 */
  new_lines: string[];
  /** 是否要求匹配位置在文件末尾（`*** End of File`）。 */
  is_end_of_file: boolean;
}

const BEGIN_PATCH = "*** Begin Patch";
const END_PATCH = "*** End Patch";
const ADD_FILE_PREFIX = "*** Add File: ";
const DELETE_FILE_PREFIX = "*** Delete File: ";
const UPDATE_FILE_PREFIX = "*** Update File: ";
const MOVE_TO_PREFIX = "*** Move to: ";
const END_OF_FILE_MARKER = "*** End of File";

function is_hunk_header(line: string): boolean {
  return (
    line.startsWith(ADD_FILE_PREFIX) ||
    line.startsWith(DELETE_FILE_PREFIX) ||
    line.startsWith(UPDATE_FILE_PREFIX) ||
    line === END_PATCH
  );
}

/** 解析 Add File 的内容行：每行必须以 `+` 开头，拼接后补齐末尾换行。 */
function parse_add_file_body(lines: string[], start: number, path: string): { contents: string; next: number } {
  const collected: string[] = [];
  let i = start;
  while (i < lines.length && !is_hunk_header(lines[i] as string)) {
    const line = lines[i] as string;
    if (!line.startsWith("+")) {
      throw new ParseError(`Invalid Add File line in ${path}: expected '+' prefix, got: ${line}`);
    }
    collected.push(line.slice(1));
    i++;
  }
  const contents = collected.length === 0 ? "" : `${collected.join("\n")}\n`;
  return { contents, next: i };
}

/** 解析 Update File 的 chunks，直到下一个文件指令 / End Patch。 */
function parse_update_chunks(
  lines: string[],
  start: number,
  path: string,
): { chunks: UpdateFileChunk[]; next: number } {
  const chunks: UpdateFileChunk[] = [];
  let i = start;
  let current: UpdateFileChunk | null = null;

  const push_current = (): void => {
    if (current === null) {
      return;
    }
    // 去掉 chunk 尾部多余的空 context 行（补丁文本结尾的空白行不属于内容）。
    while (
      current.old_lines.length > 0 &&
      current.old_lines[current.old_lines.length - 1] === "" &&
      current.new_lines[current.new_lines.length - 1] === ""
    ) {
      current.old_lines.pop();
      current.new_lines.pop();
    }
    if (current.old_lines.length === 0 && current.new_lines.length === 0) {
      throw new ParseError(`Invalid Update File hunk in ${path}: chunk has no content`);
    }
    chunks.push(current);
    current = null;
  };

  while (i < lines.length) {
    const line = lines[i] as string;
    if (is_hunk_header(line)) {
      break;
    }
    if (line === END_OF_FILE_MARKER) {
      if (current === null) {
        throw new ParseError(`Invalid Update File hunk in ${path}: stray '*** End of File'`);
      }
      current.is_end_of_file = true;
      i++;
      continue;
    }
    if (line === "@@" || line.startsWith("@@ ")) {
      push_current();
      const context = line.length > 2 ? line.slice(2).trim() : undefined;
      current = {
        change_context: context && context !== "" ? context : undefined,
        old_lines: [],
        new_lines: [],
        is_end_of_file: false,
      };
      i++;
      continue;
    }
    if (current === null) {
      // Update File 后没有 @@ 直接写 +/- 行也允许（隐式第一个 chunk）。
      current = { old_lines: [], new_lines: [], is_end_of_file: false };
    }
    if (line.startsWith("+")) {
      current.new_lines.push(line.slice(1));
    } else if (line.startsWith("-")) {
      current.old_lines.push(line.slice(1));
    } else if (line.startsWith(" ") || line === "") {
      const text = line === "" ? "" : line.slice(1);
      current.old_lines.push(text);
      current.new_lines.push(text);
    } else {
      throw new ParseError(`Invalid Update File line in ${path}: unexpected line: ${line}`);
    }
    i++;
  }
  push_current();
  return { chunks, next: i };
}

/**
 * 对应 parser.rs 的 parse_patch：把补丁文本解析成 Hunk 列表。
 * 严格要求首尾为 `*** Begin Patch` / `*** End Patch`。
 */
export function parse_patch(patch: string): Hunk[] {
  const normalized = patch.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  // 去掉补丁文本末尾因换行产生的空项。
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  // 跳过前导空行（原项目允许补丁文本前有空行）。
  let i = 0;
  while (i < lines.length && (lines[i] as string).trim() === "") {
    i++;
  }
  if (i >= lines.length || lines[i] !== BEGIN_PATCH) {
    throw new ParseError("Invalid patch: must start with '*** Begin Patch'");
  }
  i++;

  const hunks: Hunk[] = [];
  let saw_end_patch = false;

  while (i < lines.length) {
    const line = lines[i] as string;
    if (line === END_PATCH) {
      saw_end_patch = true;
      i++;
      break;
    }
    if (line === "") {
      i++;
      continue;
    }
    if (line.startsWith(ADD_FILE_PREFIX)) {
      const file_path = line.slice(ADD_FILE_PREFIX.length).trim();
      if (file_path === "") {
        throw new ParseError("Invalid Add File line: path is empty");
      }
      const { contents, next } = parse_add_file_body(lines, i + 1, file_path);
      hunks.push({ type: "add_file", path: file_path, contents });
      i = next;
      continue;
    }
    if (line.startsWith(DELETE_FILE_PREFIX)) {
      const file_path = line.slice(DELETE_FILE_PREFIX.length).trim();
      if (file_path === "") {
        throw new ParseError("Invalid Delete File line: path is empty");
      }
      hunks.push({ type: "delete_file", path: file_path });
      i++;
      continue;
    }
    if (line.startsWith(UPDATE_FILE_PREFIX)) {
      const file_path = line.slice(UPDATE_FILE_PREFIX.length).trim();
      if (file_path === "") {
        throw new ParseError("Invalid Update File line: path is empty");
      }
      i++;
      let move_path: string | undefined;
      if (i < lines.length && (lines[i] as string).startsWith(MOVE_TO_PREFIX)) {
        move_path = (lines[i] as string).slice(MOVE_TO_PREFIX.length).trim();
        if (move_path === "") {
          throw new ParseError("Invalid Move to line: path is empty");
        }
        i++;
      }
      const { chunks, next } = parse_update_chunks(lines, i, file_path);
      hunks.push({ type: "update_file", path: file_path, move_path, chunks });
      i = next;
      continue;
    }
    throw new ParseError(`Invalid patch: unexpected line at ${i + 1}: ${line}`);
  }

  if (!saw_end_patch) {
    throw new ParseError("Invalid patch: missing '*** End Patch'");
  }
  // End Patch 后只允许空白行。
  while (i < lines.length) {
    if ((lines[i] as string).trim() !== "") {
      throw new ParseError(`Invalid patch: unexpected content after '*** End Patch': ${lines[i]}`);
    }
    i++;
  }
  return hunks;
}
