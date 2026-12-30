// 对应 codex-rs/apply-patch/src/lib.rs（阶段二子集）。
//
// 原项目 lib.rs 的入口是 apply_patch / apply_patch_with_options / apply_hunks，
// 负责把解析后的 Hunk 应用到文件系统并记录变更（供上层生成 diff / 审批）。
// 阶段二实现最小闭环：
//   apply_patch(patch, cwd) -> { changes, summary }
// 支持 Add File / Delete File / Update File（含 Move to、@@ 上下文、EOF 标记）。

import { promises as fs } from "node:fs";
import path from "node:path";
import { parse_patch } from "./parser";
import { derive_new_contents_from_chunks } from "./file_update";

/** 单个文件的变更类型：A=新增，M=修改（含重命名），D=删除。 */
export interface AppliedFileChange {
  status: "A" | "M" | "D";
  path: string;
}

/** 对应 lib.rs 中 apply_patch 的结果（原项目为 ApplyPatchAction / AppliedPatchDelta 等结构）。 */
export interface ApplyPatchResult {
  changes: AppliedFileChange[];
  /** 对应 print_summary 的文本输出，作为工具结果返回给模型。 */
  summary: string;
}

async function path_exists(target: string): Promise<boolean> {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * 对应 apply-patch crate 的 apply_patch。
 * 按补丁顺序逐个应用 hunk；任一步失败即抛出错误（已写入的文件不回滚，
 * 与原项目一致：补丁应尽量作为整体提交）。
 */
export async function apply_patch(patch: string, cwd: string): Promise<ApplyPatchResult> {
  const hunks = parse_patch(patch);
  const changes: AppliedFileChange[] = [];

  for (const hunk of hunks) {
    const abs_path = path.resolve(cwd, hunk.path);

    if (hunk.type === "add_file") {
      if (await path_exists(abs_path)) {
        throw new Error(`Add File Error: file already exists: ${hunk.path}`);
      }
      await fs.mkdir(path.dirname(abs_path), { recursive: true });
      await fs.writeFile(abs_path, hunk.contents, "utf8");
      changes.push({ status: "A", path: hunk.path });
      continue;
    }

    if (hunk.type === "delete_file") {
      if (!(await path_exists(abs_path))) {
        throw new Error(`Delete File Error: file does not exist: ${hunk.path}`);
      }
      await fs.rm(abs_path);
      changes.push({ status: "D", path: hunk.path });
      continue;
    }

    // update_file（可带 Move to）
    if (!(await path_exists(abs_path))) {
      throw new Error(`Update File Error: file does not exist: ${hunk.path}`);
    }
    const original_contents = await fs.readFile(abs_path, "utf8");
    const { new_contents } = derive_new_contents_from_chunks(original_contents, hunk.chunks, hunk.path);

    if (hunk.move_path !== undefined) {
      const dest = path.resolve(cwd, hunk.move_path);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, new_contents, "utf8");
      await fs.rm(abs_path);
      changes.push({ status: "M", path: hunk.move_path });
    } else {
      await fs.writeFile(abs_path, new_contents, "utf8");
      changes.push({ status: "M", path: hunk.path });
    }
  }

  const summary = [
    "Success. Updated the following files:",
    ...changes.map((change) => `${change.status} ${change.path}`),
  ].join("\n");

  return { changes, summary };
}
