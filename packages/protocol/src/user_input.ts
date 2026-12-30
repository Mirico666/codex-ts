// 对应 codex-rs/protocol/src/user_input.rs
//
// 原枚举包含 Text / Image / LocalImage / Audio 等变体。
// 阶段一只需文本输入，故仅保留 Text（原结构中的 text_elements 字段本阶段省略）。

export type UserInput = { type: "text"; text: string };
