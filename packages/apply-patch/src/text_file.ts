// 对应 codex-rs/apply-patch/src/text_file.rs（阶段二简化）。
//
// 原项目 SourceFile 记录每一行及其原始换行符（含 CRLF），替换时保持原样。
// 阶段二简化为「\n 换行 + 记录文件末尾是否有换行」，核心职责保持一致：
//   SourceFile::parse / line_texts / apply_replacements / into_contents。

/** 对应 text_file.rs 的 Replacement：(start_index, old_len, new_lines)。 */
export interface Replacement {
  start: number;
  old_len: number;
  new_lines: string[];
}

export class SourceFile {
  private constructor(
    private lines: string[],
    private readonly ends_with_newline: boolean,
  ) {}

  /** 对应 SourceFile::parse。 */
  static parse(contents: string): SourceFile {
    const ends_with_newline = contents.endsWith("\n");
    if (contents === "") {
      return new SourceFile([], ends_with_newline);
    }
    const body = ends_with_newline ? contents.slice(0, -1) : contents;
    return new SourceFile(body.split("\n"), ends_with_newline);
  }

  /** 对应 SourceFile::line_texts。 */
  line_texts(): string[] {
    return [...this.lines];
  }

  /** 对应 SourceFile::apply_replacements：按起始下标从后往前替换，避免偏移失效。 */
  apply_replacements(replacements: Replacement[]): void {
    const ordered = [...replacements].sort((a, b) => b.start - a.start);
    for (const replacement of ordered) {
      if (replacement.start < 0 || replacement.start > this.lines.length) {
        throw new Error(`replacement start ${replacement.start} out of range`);
      }
      this.lines.splice(replacement.start, replacement.old_len, ...replacement.new_lines);
    }
  }

  /** 对应 SourceFile::into_contents。 */
  into_contents(): string {
    if (this.lines.length === 0) {
      return "";
    }
    return this.lines.join("\n") + (this.ends_with_newline ? "\n" : "");
  }
}
