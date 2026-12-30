// 对应 codex-rs/core/src/tools/handlers/apply_patch.rs（阶段二简化）。
//
// 原项目 ApplyPatchHandler 解析 FREEFORM 参数（补丁文本），经审批（PatchApproval）、
// 安全策略校验后应用到文件系统，并发 PatchApplyBegin/End 与 TurnDiff 事件。
// 阶段二简化为：解析 function 参数 `{ patch }` → 调用 @codex-ts/apply-patch → 返回 summary。
// 补丁审批与 diff 事件留待后续阶段。

import { apply_patch } from "@codex-ts/apply-patch";
import {
  FunctionCallError,
  parse_arguments,
  type ToolInvocation,
  type ToolOutput,
} from "../context";
import type { ToolHandler } from "../registry";
import { APPLY_PATCH_TOOL_NAME, create_apply_patch_tool } from "./apply_patch_spec";

interface ApplyPatchArgs {
  patch: string;
}

export class ApplyPatchHandler implements ToolHandler {
  name(): string {
    return APPLY_PATCH_TOOL_NAME;
  }

  spec() {
    return create_apply_patch_tool();
  }

  async handle(invocation: ToolInvocation): Promise<ToolOutput> {
    const args = parse_arguments<ApplyPatchArgs>(invocation.payload.arguments);
    if (typeof args.patch !== "string" || args.patch.trim() === "") {
      throw new FunctionCallError("apply_patch: 'patch' must be a non-empty string");
    }
    try {
      const result = await apply_patch(args.patch, invocation.turn_context.cwd);
      return { body: result.summary, success: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { body: `apply_patch failed: ${message}`, success: false };
    }
  }
}
