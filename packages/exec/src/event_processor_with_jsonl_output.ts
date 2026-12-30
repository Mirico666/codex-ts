// 对应 codex-rs/exec/src/event_processor_with_jsonl_output.rs（阶段一简化版）。
//
// 原实现把 app-server 通知整理成 codex exec 的 JSONL 事件结构（item.completed 等）。
// 阶段一直接逐行输出协议 EventMsg 的 JSON，便于程序化消费与测试断言。

import type { EventMsg } from "@codex-ts/protocol";
import type { EventProcessor } from "./event_processor";

export class EventProcessorWithJsonOutput implements EventProcessor {
  process_event(msg: EventMsg): void {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
  }
}
