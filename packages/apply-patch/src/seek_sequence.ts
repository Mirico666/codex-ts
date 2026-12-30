// 对应 codex-rs/apply-patch/src/seek_sequence.rs（阶段二移植）。
//
// 在原文件的 lines 中、从 start 开始查找与 pattern 相等的连续行，返回起始下标；
// 匹配严格度逐级放低：精确匹配 -> 忽略行尾空白 -> 忽略首尾空白。
// 当 eof 为 true 时优先从「文件末尾可容纳 pattern」的位置开始找。

/** 对应 seek_sequence：找不到返回 null。 */
export function seek_sequence(
  lines: string[],
  pattern: string[],
  start: number,
  eof: boolean,
): number | null {
  if (pattern.length === 0) {
    return start;
  }
  if (pattern.length > lines.length) {
    return null;
  }

  const search_start =
    eof && lines.length >= pattern.length
      ? Math.max(start, lines.length - pattern.length)
      : start;
  const last_start = lines.length - pattern.length;

  const match_at = (i: number, normalize: (line: string) => string): boolean => {
    for (let k = 0; k < pattern.length; k++) {
      if (normalize(lines[i + k] as string) !== normalize(pattern[k] as string)) {
        return false;
      }
    }
    return true;
  };

  // 1) 精确匹配
  for (let i = search_start; i <= last_start; i++) {
    if (match_at(i, (line) => line)) {
      return i;
    }
  }
  // 2) 忽略行尾空白
  for (let i = search_start; i <= last_start; i++) {
    if (match_at(i, (line) => line.trimEnd())) {
      return i;
    }
  }
  // 3) 忽略首尾空白
  for (let i = search_start; i <= last_start; i++) {
    if (match_at(i, (line) => line.trim())) {
      return i;
    }
  }
  return null;
}
