// 对应 codex-rs/core/src/tools/handlers/apply_patch_spec.ts（阶段二简化）。
//
// 原项目 apply_patch 是 FREEFORM（custom）工具，模型直接返回补丁文本，
// 由 lark grammar 约束格式（../../../assets/tools/apply_patch.lark）。
// 阶段二改为普通 function 工具，参数为 { patch: string }，降低协议复杂度；
// 补丁格式解析与 apply-patch crate 保持一致，后续阶段可切换回 freeform。

import type { ResponsesApiTool } from "@codex-ts/codex-api";

export const APPLY_PATCH_TOOL_NAME = "apply_patch";

/** 对应 apply_patch_spec.rs 的 create_apply_patch_freeform_tool（TS 侧为 function 形态）。 */
export function create_apply_patch_tool(): ResponsesApiTool {
  return {
    type: "function",
    name: APPLY_PATCH_TOOL_NAME,
    description:
      "Use apply_patch to add, update, delete or move files. Pass a patch in the " +
      "`*** Begin Patch` ... `*** End Patch` format, using `*** Add File:`, `*** Delete File:`, " +
      "`*** Update File:` (optionally with `*** Move to:`) and hunks with `@@` context, " +
      "` ` context lines, `-` removed lines and `+` added lines.",
    strict: false,
    parameters: {
      type: "object",
      properties: {
        patch: {
          type: "string",
          description: "The patch text in *** Begin Patch / *** End Patch format.",
        },
      },
      required: ["patch"],
      additionalProperties: false,
    },
  };
}
