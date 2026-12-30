// 对应 codex-rs/exec/src/event_processor_with_jsonl_output.rs（阶段二简化版）。
//
// 原实现把 app-server 通知整理成 codex exec 的 JSONL 事件结构（item.completed 等）。
// 阶段二直接逐行输出协议 EventMsg 的 JSON；收到 ExecApprovalRequest 时因 JSON 模式
// 无法交互，统一回复 denied（需要放行时请用 `-a never` 或 `-a on-request`）。

import type { EventMsg } from "@codex-ts/protocol";
import type { ApprovalSubmitter, EventProcessor } from "./event_processor";

export interface JsonOutputOptions {
  submit_approval: ApprovalSubmitter;
}

export class EventProcessorWithJsonOutput implements EventProcessor {
  constructor(private readonly options: JsonOutputOptions) {}

  async process_event(msg: EventMsg): Promise<void> {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
    if (msg.type === "exec_approval_request") {
      await this.options.submit_approval(msg.call_id, {
        type: "denied",
        rejection: "non-interactive JSON output cannot answer approval requests",
      });
    }
  }
}
