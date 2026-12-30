// 对应 codex-rs/apply-patch/src/file_update.rs（阶段二简化）。
//
// 原项目从文件系统读取原文后调用 compute_replacements 计算替换并写回；
// 阶段二把「读文件」留在 lib.ts，这里保持纯函数，便于单元测试：
//   compute_replacements(original_lines, path, chunks)
//   derive_new_contents_from_chunks(original_contents, chunks, path)

import { seek_sequence } from "./seek_sequence";
import { SourceFile, type Replacement } from "./text_file";
import type { UpdateFileChunk } from "./parser";

/** 对应 file_update.rs 的 AppliedPatch。 */
export interface AppliedPatch {
  original_contents: string;
  new_contents: string;
}

/**
 * 对应 file_update.rs 的 compute_replacements：
 * 依次为每个 chunk 定位 old_lines，并产出 (start, old_len, new_lines) 替换指令。
 * 多个 chunk 必须按文件顺序排列（原项目注释要求）。
 */
export function compute_replacements(
  original_lines: string[],
  path: string,
  chunks: UpdateFileChunk[],
): Replacement[] {
  const replacements: Replacement[] = [];
  let line_index = 0;

  for (const chunk of chunks) {
    if (chunk.change_context !== undefined) {
      const context = chunk.change_context.trim();
      let found = -1;
      for (let i = line_index; i < original_lines.length; i++) {
        if ((original_lines[i] as string).trim() === context) {
          found = i;
          break;
        }
      }
      if (found === -1) {
        throw new Error(`Failed to find context '${chunk.change_context}' in ${path}`);
      }
      line_index = found + 1;
    }

    const new_index = seek_sequence(original_lines, chunk.old_lines, line_index, chunk.is_end_of_file);
    if (new_index === null) {
      throw new Error(
        `Failed to find expected lines in ${path}:\n${chunk.old_lines.join("\n")}`,
      );
    }
    replacements.push({
      start: new_index,
      old_len: chunk.old_lines.length,
      new_lines: chunk.new_lines,
    });
    line_index = new_index + chunk.old_lines.length;
  }

  return replacements;
}

/** 对应 file_update.rs 的 derive_new_contents_from_chunks（纯函数版本）。 */
export function derive_new_contents_from_chunks(
  original_contents: string,
  chunks: UpdateFileChunk[],
  path = "<file>",
): AppliedPatch {
  const source_file = SourceFile.parse(original_contents);
  const replacements = compute_replacements(source_file.line_texts(), path, chunks);
  source_file.apply_replacements(replacements);
  return {
    original_contents,
    new_contents: source_file.into_contents(),
  };
}
