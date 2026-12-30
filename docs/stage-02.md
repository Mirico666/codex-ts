# 阶段 2 报告：工具系统与执行闭环

基准版本：`openai/codex` `rust-v0.180.0`（commit `cc8ab2e`）

## 1. 本阶段目标与范围

**目标**：把阶段一的「纯文本对话」升级为「Agent 工具循环」——模型返回 `function_call` 后，经 `ToolRouter` / `ToolRegistry` / `ToolCallRuntime` 执行本地工具，把 `function_call_output` 写回历史并再次采样，直到模型不再调用工具。同时打通一条最小审批链路（`ExecApprovalRequest` 事件 → `Op::ExecApproval` 决策）。

**已实现（本阶段范围内）**
- 协议：`ResponseItem::FunctionCall` / `FunctionCallOutput`；`AskForApproval`、`ReviewDecision`、`Op::ExecApproval`；事件 `ExecCommandBegin` / `ExecCommandOutputDelta` / `ExecCommandEnd` / `ExecApprovalRequest`（定义在 `protocol/src/approvals.ts`，对应原 `protocol/src/approvals.rs`）。
- 请求：`ResponsesApiRequest.tools` 携带 `ResponsesApiTool` 规格（`exec_command`、`apply_patch`）。
- 核心执行：`core/src/exec.ts`——子进程 spawn、流式输出、字节上限截断、超时与进程组终止。
- 补丁：新增 `packages/apply-patch`（对应 `codex-rs/apply-patch`）——`*** Begin Patch` 格式解析、`seek_sequence` 三级匹配、文件新增/修改/删除/移动。
- 工具系统：`core/src/tools/` 下 `context` / `registry` / `router` / `parallel` / `approvals` / `spec_plan` 与 handlers（`shell_spec` / `exec_command` / `apply_patch_spec` / `apply_patch`）。
- 工具循环：`run_sampling_request` 改为 `for (;;)` 循环；`output_item_done(function_call)` 收集调用 → `ToolCallRuntime.dispatch_all` 并发执行 → 回填 `function_call_output` → 再采样。
- 审批：`Config.approval_policy`（`untrusted` / `on-request` / `never`）；`untrusted` 下非白名单命令发 `ExecApprovalRequest` 并等待 `Op::ExecApproval`；`exec` 前端（human）在 TTY 下询问 y/N、非 TTY / `--json` 自动拒绝；CLI 新增 `-a/--ask-for-approval`。
- 提交并发：`submission_loop` 以「启动但不阻塞」方式运行 turn，保证 turn 等待审批时仍能处理 `Op::ExecApproval`；`Session.shutdown_and_wait` 等待所有后台 turn。
- 前端：human 输出展示 `$ <cmd>`、命令输出、退出码提示；JSONL 输出新增工具事件。

**本阶段刻意不做**：沙箱隔离（阶段三）、`execpolicy` 规则引擎（阶段三）、PTY/session 式 `exec_command`、`write_stdin`、补丁审批与 diff 事件（`PatchApplyBegin/End`、`TurnDiff`）、hooks、压缩、持久化、TUI、app-server。

## 2. 新增功能

| 能力 | 说明 |
|---|---|
| 工具调用闭环 | 模型返回 `function_call` → `exec_command` / `apply_patch` 执行 → 结果回填 → 再采样，支持同响应多工具并发 |
| 命令执行工具 `exec_command` | shell 包装执行、流式输出事件、退出码、超时终止、输出上限 |
| 文件补丁工具 `apply_patch` | 支持 `*** Add File` / `*** Delete File` / `*** Update File`（含 `*** Move to`、`@@` 上下文、`*** End of File`），模糊匹配（exact → rstrip → trim） |
| 最小审批 | `AskForApproval` 三态；`untrusted` + 非安全白名单命令触发审批事件；人工批准/拒绝；`never`/`on-request` 直接放行（阶段二无沙箱） |
| 命令事件流 | `exec_command_begin` / `exec_command_output_delta`（base64 chunk） / `exec_command_end` |
| 并发提交与审批通道 | `Session.submit_op` + `CodexThread.submit(Op::ExecApproval)`；`submission_loop` 不再被 turn 阻塞 |

## 3. 新增文件与模块

### `packages/protocol`（对应 `codex-rs/protocol`）
| 文件 | 变更 | 内容 |
|---|---|---|
| `src/models.ts` | 修改 | 新增 `FunctionCall` / `FunctionCallOutput` 两种 `ResponseItem`；`function_call_output_item` 构造器 |
| `src/protocol.ts` | 修改 | 新增 `AskForApproval`、`ReviewDecision`、`ParsedCommand`、`ExecCommandSource/Status`、`ExecCommandBegin/OutputDelta/End` 事件、`Op`（仅 `exec_approval`），扩展 `EventMsg` |
| `src/approvals.ts` | 新增 | `ExecApprovalRequestEvent`（对应 `protocol/src/approvals.rs`） |
| `src/index.ts` | 修改 | 导出 `approvals` |

### `packages/codex-api`
| 文件 | 变更 | 内容 |
|---|---|---|
| `src/common.ts` | 修改 | 新增 `ResponsesApiTool`；`ResponsesApiRequest.tools?: ResponsesApiTool[]` |

### `packages/apply-patch`（新增包，对应 `codex-rs/apply-patch`）
| 文件 | 对应原文件 | 内容 |
|---|---|---|
| `package.json` | `Cargo.toml` | 新 workspace 包 `@codex-ts/apply-patch` |
| `src/parser.ts` | `src/parser.rs` | `ParseError`、`Hunk`、`UpdateFileChunk`、`parse_patch` |
| `src/seek_sequence.ts` | `src/seek_sequence.rs` | `seek_sequence`（三级匹配 + eof 优先） |
| `src/text_file.ts` | `src/text_file.rs` | `SourceFile`、`Replacement`（简化：仅 `\n`，保留末尾换行） |
| `src/file_update.ts` | `src/file_update.rs` | `compute_replacements`、`derive_new_contents_from_chunks` |
| `src/lib.ts` | `src/lib.rs` | `apply_patch(patch, cwd)`、`AppliedFileChange`、`ApplyPatchResult` |
| `src/index.ts` | `lib.rs` 导出 | 模块导出 |
| `tests/apply_patch.test.ts` | 原 `tests` | 解析、匹配、替换、文件系统应用 |

### `packages/core`（对应 `codex-rs/core`）
| 文件 | 变更 | 内容 |
|---|---|---|
| `src/exec.ts` | 新增 | `ExecParams`、`ExecResult`、`exec`、`aggregate_output`、`append_capped`、`finalize_exec_result` |
| `src/config.ts` | 修改 | `Config.approval_policy`、`ConfigOverrides.approval_policy`、`parse_approval_policy` |
| `src/client_common.ts` | 修改 | `Prompt.tools: ResponsesApiTool[]` |
| `src/codex_thread.ts` | 修改 | 新增 `submit(op: Op): Promise<string>` |
| `src/index.ts` | 修改 | 导出 `exec` 与 `tools/*` |
| `src/session/submission.ts` | 修改 | `SubmissionOp` 增加 `protocol` 分支（`Op`） |
| `src/session/turn_context.ts` | 修改 | 新增 `tool_router: ToolRouter` |
| `src/session/turn.ts` | 修改 | `build_prompt` 携带工具规格；`run_sampling_request` 改为工具循环并回填 `function_call_output` |
| `src/session/session.ts` | 修改 | 新增 `submit_op`、`request_exec_approval`、`resolve_exec_approval`、`track_turn`；关闭时释放审批 |
| `src/session/handlers.ts` | 修改 | turn 后台启动不阻塞提交队列；新增 `handle_protocol_op`（`Op::ExecApproval`） |
| `src/tools/context.ts` | 新增 | `ToolPayload`、`ToolInvocation`、`ToolOutput`、`FunctionCallError`、`parse_arguments` |
| `src/tools/registry.ts` | 新增 | `ToolHandler`、`ToolRegistry` |
| `src/tools/router.ts` | 新增 | `ToolRouter`（`tool_specs` / `has` / `dispatch_tool_call`） |
| `src/tools/parallel.ts` | 新增 | `ToolCallRuntime`（`dispatch_all` 并发执行、按调用顺序返回） |
| `src/tools/approvals.ts` | 新增 | `ExecApprovalRequirement`、`is_safe_command`、`approval_requirement`、`request_exec_approval` |
| `src/tools/spec_plan.ts` | 新增 | `build_tool_specs`、`build_tool_router` |
| `src/tools/handlers/shell_spec.ts` | 新增 | `create_exec_command_tool`、`EXEC_COMMAND_TOOL_NAME` |
| `src/tools/handlers/exec_command.ts` | 新增 | `ExecCommandHandler`（审批 → begin → exec → delta → end） |
| `src/tools/handlers/apply_patch_spec.ts` | 新增 | `create_apply_patch_tool`、`APPLY_PATCH_TOOL_NAME` |
| `src/tools/handlers/apply_patch.ts` | 新增 | `ApplyPatchHandler` |
| `src/tools/handlers/index.ts` | 新增 | handlers 导出（对应 `handlers/mod.rs`） |
| `tests/exec.test.ts` | 新增 | 输出采集/退出码、流式回调与字节上限、超时终止 |
| `tests/tools.test.ts` | 新增 | exec_command 循环、apply_patch 循环、审批拒绝/批准/白名单 |
| `tests/turn.test.ts` | 修改 | 断言请求携带两个工具规格 |
| `tests/config.test.ts` | 修改 | 新增 `approval_policy` 解析测试 |

### `packages/exec` 与 `packages/cli`
| 文件 | 变更 | 内容 |
|---|---|---|
| `exec/src/event_processor.ts` | 修改 | 新增 `ApprovalSubmitter`；`process_event` 可异步 |
| `exec/src/event_processor_with_human_output.ts` | 修改 | 命令展示、输出分流、退出/拒绝提示、TTY 审批交互 |
| `exec/src/event_processor_with_jsonl_output.ts` | 修改 | JSONL 输出 + 非交互审批自动拒绝 |
| `exec/src/lib.ts` | 修改 | `Cli.approval_policy`；创建 `submit_approval` 并注入处理器；`await process_event` |
| `cli/src/main.ts` | 修改 | 解析 `-a/--ask-for-approval`；版本 `0.1.0-ts-stage2`；帮助文案 |
| `cli/tests/exec.test.ts` | 修改 | 新增工具闭环与 JSON 审批拒绝测试 |

### 脚本与测试辅助（非原项目代码）
| 文件 | 变更 | 内容 |
|---|---|---|
| `scripts/mock-responses-server.ts` | 修改 | `script` 脚本化响应（文本 / `tool_calls`），输出 `function_call` SSE 事件 |
| `scripts/demo.ts` | 修改 | 脚本化 mock 演示 exec_command 工具闭环（human + json） |

## 4. 文件对应关系（Rust → TypeScript）

| 原项目文件 | 复现文件 | 说明 |
|---|---|---|
| `codex-rs/protocol/src/models.rs` | `packages/protocol/src/models.ts` | 新增 `FunctionCall` / `FunctionCallOutput` 变体与构造器 |
| `codex-rs/protocol/src/approvals.rs` | `packages/protocol/src/approvals.ts` | 仅 `ExecApprovalRequestEvent`（字段子集） |
| `codex-rs/protocol/src/protocol.rs` | `packages/protocol/src/protocol.ts` | 新增工具事件、`AskForApproval`、`ReviewDecision`（简化）、`Op::ExecApproval` |
| `codex-rs/codex-api/src/common.rs` | `packages/codex-api/src/common.ts` | 新增 `ResponsesApiTool`（对应 `codex-tools/responses_api.rs`） |
| `codex-rs/core/src/exec.rs` | `packages/core/src/exec.ts` | `exec` / `aggregate_output` / `append_capped` / `finalize_exec_result`；无沙箱 |
| `codex-rs/core/src/config/mod.rs` | `packages/core/src/config.ts` | 新增 `approval_policy` |
| `codex-rs/core/src/tools/context.rs` | `packages/core/src/tools/context.ts` | `ToolInvocation` / `ToolPayload` / `ToolOutput` / `FunctionCallError`；`parse_arguments` 从 `handlers/mod.rs` 移入以避免 TS 循环依赖 |
| `codex-rs/core/src/tools/registry.rs` | `packages/core/src/tools/registry.ts` | `ToolHandler`（≈ CoreToolRuntime/ToolExecutor）、`ToolRegistry` |
| `codex-rs/core/src/tools/router.rs` | `packages/core/src/tools/router.ts` | `ToolRouter`（规格暴露 + 调用分发 + 错误收敛） |
| `codex-rs/core/src/tools/parallel.rs` | `packages/core/src/tools/parallel.ts` | `ToolCallRuntime.dispatch_all`（Promise.all 并发，按序返回） |
| `codex-rs/core/src/tools/approvals.rs` + `execpolicy` | `packages/core/src/tools/approvals.ts` | 简化为静态安全命令白名单 + 审批请求 |
| `codex-rs/core/src/tools/spec_plan.rs` | `packages/core/src/tools/spec_plan.ts` | `build_tool_specs` / `build_tool_router` |
| `codex-rs/core/src/tools/handlers/shell_spec.rs` | `packages/core/src/tools/handlers/shell_spec.ts` | `create_exec_command_tool`（参数子集） |
| `codex-rs/core/src/tools/handlers/unified_exec.rs` | `packages/core/src/tools/handlers/exec_command.ts` | `ExecCommandHandler`（同步执行替代 PTY 会话） |
| `codex-rs/core/src/tools/handlers/apply_patch_spec.rs` | `packages/core/src/tools/handlers/apply_patch_spec.ts` | freeform 工具 → function 工具 `{patch}` |
| `codex-rs/core/src/tools/handlers/apply_patch.rs` | `packages/core/src/tools/handlers/apply_patch.ts` | `ApplyPatchHandler`（无补丁审批/diff 事件） |
| `codex-rs/core/src/tools/handlers/mod.rs` | `packages/core/src/tools/handlers/index.ts` | 导出；`parse_arguments` 移至 `tools/context.ts` |
| `codex-rs/core/src/tools/orchestrator.rs` | （未单独建文件） | 审批与执行编排简化进 `ExecCommandHandler.handle` |
| `codex-rs/apply-patch/src/parser.rs` | `packages/apply-patch/src/parser.ts` | `Hunk` / `UpdateFileChunk` / `parse_patch` |
| `codex-rs/apply-patch/src/seek_sequence.rs` | `packages/apply-patch/src/seek_sequence.ts` | 同名 `seek_sequence` |
| `codex-rs/apply-patch/src/text_file.rs` | `packages/apply-patch/src/text_file.ts` | `SourceFile` / `Replacement`（简化换行处理） |
| `codex-rs/apply-patch/src/file_update.rs` | `packages/apply-patch/src/file_update.ts` | `compute_replacements` / `derive_new_contents_from_chunks` |
| `codex-rs/apply-patch/src/lib.rs` | `packages/apply-patch/src/lib.ts` | `apply_patch` / `AppliedFileChange` / `ApplyPatchResult` |
| `codex-rs/core/src/session/submission.rs` | `packages/core/src/session/submission.ts` | 新增 `SubmissionOp.protocol` |
| `codex-rs/core/src/session/turn.rs` | `packages/core/src/session/turn.ts` | `run_sampling_request` 工具循环 |
| `codex-rs/core/src/session/session.ts` | `packages/core/src/session/session.ts` | 审批等待表、`submit_op`、后台 turn 跟踪 |
| `codex-rs/core/src/session/handlers.rs` | `packages/core/src/session/handlers.ts` | 非阻塞 turn 启动 + `Op::ExecApproval` 分发 |
| `codex-rs/exec/src/event_processor*.rs` | `packages/exec/src/event_processor*.ts` | 工具事件展示与审批交互 |
| `codex-rs/cli/src/main.rs` | `packages/cli/src/main.ts` | 新增 `-a/--ask-for-approval` |

## 5. 调用链路

### 5.1 参数与配置

```
codex exec [-a untrusted] "prompt"
└─ cli/src/main.ts dispatch_cli -> parse_exec_args -> ExecCli { prompt, json, approval_policy, config_overrides }
   └─ exec run_main: load_config(overrides)  (approval_policy 来自 -a > config.toml > 默认 on-request)
```

### 5.2 工具循环（核心）

```
thread.submit_turn_input
└─ Session.submit_turn_input -> tx_sub.push(turn_input)
   └─ submission_loop: 不阻塞地启动 handle_turn_input（sess.track_turn），继续消费后续提交
      └─ handle_turn_input:
         ├─ turn_context = { ..., tool_router: build_tool_router() }
         ├─ send_event(TurnStarted)
         └─ run_turn:
            ├─ record_items(user message)
            └─ run_sampling_request 循环:
               ├─ build_prompt(history, turn_context) -> Prompt { tools: tool_router.tool_specs() }
               ├─ client_session.stream -> POST /responses  (tools=[exec_command, apply_patch])
               ├─ 消费 ResponseEvent:
               │  ├─ output_text_delta -> send_event(AgentMessageContentDelta)
               │  └─ output_item_done:
               │     ├─ message(assistant) -> record + AgentMessage + last_agent_message
               │     ├─ function_call -> record + 收集到 tool_calls
               │     └─ reasoning -> record
               ├─ tool_calls 为空 -> return last_agent_message
               └─ ToolCallRuntime.dispatch_all(tool_calls):
                  └─ ToolRouter.dispatch_tool_call(tool_name)
                     ├─ ExecCommandHandler.handle:
                     │  ├─ parse_arguments -> { cmd, workdir?, timeout_ms? }
                     │  ├─ approval_requirement(approval_policy, argv)
                     │  │  ├─ skip -> 直接执行
                     │  │  └─ needs_approval -> request_exec_approval:
                     │  │     ├─ session.request_exec_approval -> push ExecApprovalRequest 事件并挂起等待
                     │  │     └─ 前端 process_event -> (TTY: 询问 y/N; 非 TTY/json: denied)
                     │  │        └─ thread.submit(Op::ExecApproval)
                     │  │           └─ submission_loop -> handle_protocol_op -> session.resolve_exec_approval
                     │  │        └─ denied -> send_event(ExecCommandEnd{status:declined}) -> output "Command rejected: ..."
                     │  ├─ send_event(ExecCommandBegin)
                     │  ├─ core/exec.exec({ command, cwd, timeout_ms, on_output })
                     │  │  └─ on_output -> send_event(ExecCommandOutputDelta{ chunk: base64 })
                     │  └─ send_event(ExecCommandEnd{ aggregated_output, exit_code, duration_ms, status })
                     │     -> ToolOutput { body: "Exit code: ...\nWall time: ...\nOutput:\n..." }
                     └─ ApplyPatchHandler.handle:
                        ├─ parse_arguments -> { patch }
                        └─ apply_patch(patch, cwd):
                           ├─ parse_patch -> Hunk[]
                           ├─ Add File: mkdir + write
                           ├─ Delete File: rm
                           └─ Update File: derive_new_contents_from_chunks -> write / Move to
                           -> ToolOutput { body: "Success. Updated the following files:\n..." }
               ├─ 把每个结果包装为 function_call_output_item(call_id, body) 写入历史
               └─ 回到循环顶部 -> 下一次采样（历史含 function_call + function_call_output）
```

### 5.3 结束与退出

```
最终轮无 tool_calls -> send_event(TurnComplete { last_agent_message })
└─ exec run_main 收到 TurnComplete 跳出循环
   └─ thread.shutdown_and_wait：
      ├─ 释放未决审批（denied: session shutting down）
      ├─ tx_sub.close() -> submission_loop 结束
      ├─ await 所有 pending turns
      └─ rx_event.close()
```

## 6. 功能触发命令与入口

| 入口 | 命令 | 说明 |
|---|---|---|
| 工具闭环演示 | `pnpm demo` | 脚本化 mock 返回 `exec_command` 调用 → 执行 → 回填 → 最终文本（human + json 两遍） |
| 全量测试 | `pnpm test` | 29 项（apply-patch 5、exec 3、tools 4、config 4、turn 3、sse 4、cli 6） |
| 类型检查 | `pnpm typecheck` | `tsc --noEmit` |
| 真实模型工具调用 | `OPENAI_API_KEY=sk-... pnpm codex exec "列出当前目录"` | 模型可调用 `exec_command` / `apply_patch` |
| 开启审批 | `pnpm codex exec -a untrusted "创建文件 foo.txt"` | TTY 下 y/N；非 TTY 自动拒绝 |
| JSON 事件 | `pnpm codex exec --json "..."` | 输出含 `exec_command_begin/output_delta/end`、`exec_approval_request` |
| 配置审批策略 | `config.toml` 中 `approval_policy = "untrusted"` 或 `-c approval_policy=never` | 优先级：`-a` > 配置/`-c` > 默认 `on-request` |
| 手动调 mock | `tsx scripts/mock-responses-server.ts` | 默认文本回复，可配合 `-c` 调试 |

## 7. 与原项目的实现差异

1. **`exec_command` 的形态**：原项目 `exec_command` 由 `unified_exec` 实现，是 PTY 会话式工具（参数 `tty` / `yield_time_ms` / `max_output_tokens` / `shell` / `login`，返回 `session_id`，配套 `write_stdin` 交互）。阶段二简化为同步执行：参数改为 `cmd` / `workdir` / `timeout_ms`，一次性返回完整结果；无 PTY、无后台 session、无 `write_stdin`、无行内交互输入。
2. **`apply_patch` 的协议形态**：原项目对 GPT-5 类是 FREEFORM（custom）工具（响应为 `custom_tool_call`，参数受 lark grammar 约束）。阶段二改为普通 function 工具 `{ "patch": "..." }`；`ResponseItem` 未引入 `CustomToolCall`。同时缺少 `PatchApplyBegin/End`、`TurnDiff` 事件与补丁级审批。
3. **`apply-patch` 库的范围**：未实现 `environment_id` 前缀、lenient 解析模式、流式解析器、`src/text_file.rs` 对 CRLF 的原样保留（TS 统一按 `\n` 处理并保留末尾换行）、符号链接与路径 URI 语义；补丁失败的原子性未做（原项目同样不保证跨文件回滚）。
4. **工具协议子集**：`ResponseItem` 仅 4 种形态；请求只发送函数工具，不含 `namespace` 工具 / tool_search / web_search / local_shell / code_mode；`tool_choice` 固定 `"auto"`；不按模型能力裁剪工具。
5. **审批与执行策略**：原项目 `AskForApproval` 还包含 `granular`（细粒度审批配置），判定由 `codex-execpolicy` 规则引擎（前缀规则、修订、会话级缓存）完成，并支持 Guardian 审批评审；`ReviewDecision` 有 8 个变体。阶段二用静态安全命令白名单（`is_safe_command`）近似，只支持 `approved` / `denied` 两种决策，`Op::ExecApproval` 的 `id` 直接用 `call_id` 关联（原项目用审批请求的 submission id），不提供 `available_decisions`、`proposed_execpolicy_amendment` 等字段；`on-request` 与 `never` 在阶段二（无沙箱）下等同放行。
6. **无沙箱**：原项目在默认沙箱（Seatbelt / seccomp / bwrap / Windows）中运行命令，失败后可按策略升级为「请求审批后无沙箱重试」。阶段二所有命令直接以当前用户权限运行，沙箱在阶段三实现；因此 `on-request` 的「沙箱失败 → 升级审批」路径本阶段不存在。
7. **事件字段简化**：`ExecCommandBegin/End` 省略 `plugin_id` / `script_path` / `process_id` / `interaction_input` 等字段；`duration`（Rust `Duration`）改为 `duration_ms`；`parsed_cmd` 只产出 `unknown` 形态（原项目有 `read` / `list_files` / `search` 等解析）；`ExecCommandSource` 仅 `agent` / `user`；`chunk` 保持 base64 与 Rust 侧一致。
8. **工具输出格式**：`exec_command` 返回经典文本格式（`Exit code: ...` / `Wall time: ...` / `Output: ...`），原项目 `unified_exec` 输出为结构化 JSON schema；`apply_patch` 返回 `Success. Updated the following files:` 摘要（与原项目 `print_summary` 接近但不含 diff 内容）。
9. **执行与安全细节**：`exec.ts` 以 `spawn` + `detached` 进程组 + 超时 SIGTERM/SIGKILL 实现；原项目还有 `EXEC_OUTPUT_MAX_BYTES` 截断后继续读取丢弃、合成退出码（信号退出按 128+signal）、Windows 沙箱/`cmd` 路径探测、网络代理环境变量注入等。TS 取默认 64 KiB 上限、信号退出码记为 `-1`、Windows 仅 `cmd.exe` 包装。
10. **并发与取消**：`ToolCallRuntime.dispatch_all` 用 `Promise.all` 无上限并发、无取消令牌；原项目有并发预算、取消令牌、生命周期事件与执行轨迹（`call_trace` / `executed_tool_calls`）。`Session` 改为后台 turn + 提交循环并行处理 protocol Op（单线程事件循环近似原 tokio 任务模型）。
11. **编排与扩展点**：原项目 `ToolOrchestrator` 统一处理审批/沙箱/重试，并有 Pre/PostToolUse hooks、原生审批人（native review）、diff tracker、telemetry；阶段二将编排简化进 `ExecCommandHandler.handle`，未建 `orchestrator.ts`、未接 hooks/telemetry。`parse_arguments` 从 `handlers/mod.rs` 移到 `tools/context.ts` 以避免 TS 模块循环依赖。
12. **CLI 选项**：新增 `-a/--ask-for-approval`；未实现 `--full-auto`、`--sandbox`、`--dangerously-bypass-approvals-and-sandbox`、`--output-last-message`、`--output-schema` 等 exec 选项（沙箱相关留到阶段三）。
13. **系统提示词**：基础指令仍为阶段一的精简常量，未加入原项目针对工具使用/审批/沙箱的大段行为规范。
14. **测试与 mock**：`scripts/mock-responses-server.ts` 支持脚本化 `tool_calls`，原项目无对应；测试数量 29 项，覆盖范围小于原项目。

## 8. 无法完全复现的部分及原因

| 项 | 原因 |
|---|---|
| PTY / 行内交互式 `exec_command`（unified_exec 会话、`write_stdin`） | 需要原生 PTY 绑定（如 `node-pty`）与终端作业控制；纯 Node 标准库无法提供等价能力，且阶段二核心学习目标是工具循环，先用同步执行覆盖 |
| Freeform（custom）工具与 lark grammar 校验 | Responses API 的 custom tool 协议细节依赖服务端校验；TS 侧先用 function 工具等价表达补丁参数，后续可补 `custom_tool_call` 分支 |
| 内核级沙箱与审批联动（Seatbelt / seccomp / bwrap / Windows Restricted Token） | 纯 TypeScript 无法实现内核级隔离；阶段三用系统工具（`bwrap` / `sandbox-exec`）近似并明确限制 |
| 完整 `execpolicy` 规则引擎与 Guardian 审批评审 | 原项目为独立 crate + 复杂的规则/修订/评审流程；阶段二只保留最小审批链路（事件 + `Op::ExecApproval`），规则引擎在阶段三实现 |
| `TurnDiffTracker` / 补丁 diff 事件与流式 diff 展示 | 依赖 `similar` 等 diff 库与 TUI 展示；阶段二只提供文件变更摘要，diff 追踪留待阶段五/TUI 或阶段三补丁审批阶段 |
| 遥测/追踪/执行轨迹（`codex-otel`、`call_trace`、`executed_tool_calls`） | 属于工程化能力，阶段八统一补齐 |
| Windows 平台完整执行与 PowerShell 支持 | 当前沙箱为 Linux；代码保留 `cmd.exe` 分支，但未在 Windows 验证 |

## 9. 验证结果

- `pnpm typecheck`：通过（tsc --noEmit，strict）。
- `pnpm test`：**29 项全部通过**：
  - `packages/apply-patch/tests/apply_patch.test.ts`（5）：补丁解析（Add/Update/Move/Delete、`@@` 上下文、`*** End of File`、非法输入）、`seek_sequence` 三级匹配、多 chunk 替换、临时目录文件系统操作。
  - `packages/core/tests/exec.test.ts`（3）：stdout/stderr/退出码、流式回调与 16 字节输出上限、200ms 超时终止进程组。
  - `packages/core/tests/tools.test.ts`（4）：`exec_command` 工具循环（事件 + 回填 + 二次请求结构 + 工具规格）、`apply_patch` 工具循环、`untrusted` 拒绝（declined、文件未创建、模型收到拒绝原因）、`untrusted` 批准 + 安全白名单免审批。
  - `packages/core/tests/config.test.ts`（4）：TOML 解析、配置加载、默认值 + `approval_policy` 解析。
  - `packages/core/tests/turn.test.ts`（3）：单轮、多轮历史、HTTP 错误（更新为校验 tools 规格）。
  - `packages/codex-api/tests/sse.test.ts`（4）：SSE 解析与事件映射。
  - `packages/cli/tests/exec.test.ts`（6）：版本/帮助、未实现子命令、human/json 输出、工具闭环 human 输出、`--json -a untrusted` 自动拒绝审批。
- `pnpm demo`：脚本化 mock 下 human 输出 `$ echo hello from exec_command` → `hello from exec_command` → `Done. The command finished successfully.`；JSONL 输出含 `exec_command_begin` / `exec_command_output_delta` / `exec_command_end`，退出码 0；共 4 次模型请求（两次运行各 2 次，即每次 1 次工具调用 + 1 次最终文本）。

## 10. 下一阶段预告（阶段 3：沙箱、审批与执行策略）

- `protocol/src/{permissions,sandbox}.ts`：`SandboxPolicy` / `SandboxType`。
- `sandboxing` + `execpolicy` 包：Linux `bwrap` / macOS `sandbox-exec` 近似执行隔离；规则文件前缀匹配（Allow/Deny）；`--sandbox` 参数与配置接入。
- 审批联动：沙箱执行失败 → 按策略升级为「请求审批后无沙箱重试」；`exec` 审批输出与规则修订。
- `network-proxy` 策略判定（域名白名单/黑名单）。
