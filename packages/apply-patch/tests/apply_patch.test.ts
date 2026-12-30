import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  apply_patch,
  derive_new_contents_from_chunks,
  parse_patch,
  ParseError,
  seek_sequence,
} from "../src/index.ts";

test("parse_patch：解析 Add / Update(+Move) / Delete 与 @@ 上下文", () => {
  const patch = [
    "*** Begin Patch",
    "*** Add File: hello.txt",
    "+hello",
    "+world",
    "*** Update File: src/a.ts",
    "*** Move to: src/b.ts",
    "@@ function foo",
    " line1",
    "-old",
    "+new",
    "*** Delete File: old.txt",
    "*** End Patch",
  ].join("\n");

  const hunks = parse_patch(patch);
  assert.equal(hunks.length, 3);
  assert.deepEqual(hunks[0], { type: "add_file", path: "hello.txt", contents: "hello\nworld\n" });
  assert.deepEqual(hunks[1], {
    type: "update_file",
    path: "src/a.ts",
    move_path: "src/b.ts",
    chunks: [
      {
        change_context: "function foo",
        old_lines: ["line1", "old"],
        new_lines: ["line1", "new"],
        is_end_of_file: false,
      },
    ],
  });
  assert.deepEqual(hunks[2], { type: "delete_file", path: "old.txt" });
});

test("parse_patch：*** End of File 标记与非法补丁报错", () => {
  const hunks = parse_patch(
    ["*** Begin Patch", "*** Update File: a.txt", "@@", "-tail", "+tail2", "*** End of File", "*** End Patch"].join("\n"),
  );
  assert.equal(hunks.length, 1);
  const hunk = hunks[0];
  assert.equal(hunk?.type, "update_file");
  if (hunk?.type === "update_file") {
    assert.equal(hunk.chunks[0]?.is_end_of_file, true);
  }

  assert.throws(() => parse_patch("not a patch"), ParseError);
  assert.throws(() => parse_patch("*** Begin Patch\n*** Add File: a\nhello\n*** End Patch"), ParseError);
  assert.throws(() => parse_patch("*** Begin Patch\n*** Update File: a\n?bad line\n*** End Patch"), ParseError);
});

test("seek_sequence：精确 -> 忽略行尾空白 -> 忽略首尾空白，eof 优先末尾", () => {
  const lines = ["a", " b ", "c", "b"];
  // 精确匹配优先：["b"] 在 3 处精确命中，即使 1 处 rstrip 后也等于 "b"。
  assert.equal(seek_sequence(lines, ["b"], 0, false), 3);
  // 精确无果时 -> 忽略行尾空白，命中 1。
  assert.equal(seek_sequence(lines, [" b"], 0, false), 1);
  assert.equal(seek_sequence(lines, ["b "], 0, false), 3);
  // 从 start=2 起忽略首尾空白，命中 3。
  assert.equal(seek_sequence(lines, [" b"], 2, false), 3);
  assert.equal(seek_sequence(lines, ["b"], 0, true), 3);
  assert.equal(seek_sequence(lines, ["missing"], 0, false), null);
  assert.equal(seek_sequence(lines, [], 2, false), 2);
});

test("derive_new_contents_from_chunks：多 chunk 顺序替换并保留末尾换行", () => {
  const original = ["function foo() {", "  const a = 1;", "  return a;", "}", "", "function bar() {", "  return 2;", "}", ""].join("\n");
  const chunks = [
    { change_context: "function foo() {", old_lines: ["  const a = 1;"], new_lines: ["  const a = 2;"], is_end_of_file: false },
    { change_context: "function bar() {", old_lines: ["  return 2;"], new_lines: ["  return 3;"], is_end_of_file: false },
  ];
  const { new_contents } = derive_new_contents_from_chunks(original, chunks, "file.ts");
  assert.equal(
    new_contents,
    ["function foo() {", "  const a = 2;", "  return a;", "}", "", "function bar() {", "  return 3;", "}", ""].join("\n"),
  );
});

test("apply_patch：在临时目录新增、修改、移动、删除文件", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-ts-patch-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const add = await apply_patch(
    ["*** Begin Patch", "*** Add File: nested/hello.txt", "+hello", "+world", "*** End Patch"].join("\n"),
    dir,
  );
  assert.deepEqual(add.changes, [{ status: "A", path: "nested/hello.txt" }]);
  assert.equal(await fs.readFile(path.join(dir, "nested/hello.txt"), "utf8"), "hello\nworld\n");

  const update = await apply_patch(
    ["*** Begin Patch", "*** Update File: nested/hello.txt", "@@", " hello", "-world", "+codex", "*** End Patch"].join("\n"),
    dir,
  );
  assert.deepEqual(update.changes, [{ status: "M", path: "nested/hello.txt" }]);
  assert.equal(await fs.readFile(path.join(dir, "nested/hello.txt"), "utf8"), "hello\ncodex\n");

  const move = await apply_patch(
    ["*** Begin Patch", "*** Update File: nested/hello.txt", "*** Move to: moved.txt", "@@", "-codex", "+codex-ts", "*** End Patch"].join("\n"),
    dir,
  );
  assert.deepEqual(move.changes, [{ status: "M", path: "moved.txt" }]);
  assert.equal(await fs.readFile(path.join(dir, "moved.txt"), "utf8"), "hello\ncodex-ts\n");

  const del = await apply_patch(["*** Begin Patch", "*** Delete File: moved.txt", "*** End Patch"].join("\n"), dir);
  assert.deepEqual(del.changes, [{ status: "D", path: "moved.txt" }]);
  await assert.rejects(() => fs.readFile(path.join(dir, "moved.txt"), "utf8"));

  // 上下文不匹配时返回错误信息。
  await fs.writeFile(path.join(dir, "existing.txt"), "only line\n", "utf8");
  await assert.rejects(
    () =>
      apply_patch(
        ["*** Begin Patch", "*** Update File: existing.txt", "@@", "-missing line", "+new line", "*** End Patch"].join("\n"),
        dir,
      ),
    /Failed to find expected lines in existing\.txt/,
  );
});
