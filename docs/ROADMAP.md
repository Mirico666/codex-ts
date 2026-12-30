# codex-ts 复现路线图

目标：以 `openai/codex`（基准版本 `rust-v0.180.0`）为蓝本，用 TypeScript 从 0 到 1 复现其架构与核心链路，用于学习 Agent 系统的设计思路。每个阶段**只实现当前链路所需的代码**，不预留死代码；阶段完成后可运行、可测试，并单独编写阶段报告（`docs/stage-XX.md`）。

## 复现约定

- **包划分对应 Rust crate**：`codex-rs/<crate>` → `packages/<crate>`（阶段一为 `protocol`、`codex-api`、`core`、`exec`、`cli`；阶段二新增 `apply-patch`）。
- **文件名、类型名、函数名与原项目一致**：文件沿用 `snake_case.ts`；函数保留 `snake_case`（如 `run_turn`、`build_responses_request`、`submission_loop`）；类型保持 `PascalCase`（如 `Session`、`TurnContext`、`EventMsg`）；JSON 字段保持原始 `snake_case`（与原项目 serde 序列化结果兼容）。
- **逐步对齐，而非一次性照搬**：原项目一个文件常包含几十个分支/服务依赖；每阶段只抽取当前链路涉及的分支，其余在后续阶段按需加入。
- **可离线验收**：不依赖真实 OpenAI Key 也能跑通链路（内置 mock Responses API 服务器）；真实调用走 `OPENAI_API_KEY`。
- **所有差异显式记录**：每阶段报告列出与原项目的差异，以及无法完全复现的原因。

## 阶段总览

| 阶段 | 主题 | 对应原项目核心模块 | 状态 |
|---|---|---|---|
| 1 | 最小对话闭环（CLI → 配置 → Session/Turn → ModelClient → SSE → 事件流） | `protocol`、`codex-api`、`core`（config/client/session/turn/thread_manager）、`exec`、`cli` | ✅ 已完成 |
| 2 | 工具系统与执行闭环（function_call → 调度 → 执行 → 结果回填 → 再次采样） | `core/src/tools/*`、`core/src/exec.rs`、`apply-patch`、`protocol` 工具事件 | ✅ 已完成 |
| 3 | 沙箱、审批与执行策略 | `sandboxing`、`linux-sandbox`、`execpolicy`、`core/src/exec_policy`、`network-proxy`、Guardian | 待开始 |
| 4 | 持久化、历史与上下文管理 | `rollout`、`history`、`context_manager`、`compact`、`agents_md`、`state` | 待开始 |
| 5 | TUI 交互界面 | `tui`（事件循环、聊天渲染、审批交互、斜杠命令） | 待开始 |
| 6 | 扩展体系：MCP、Hooks、Skills、Plugins | `codex-mcp`、`rmcp-client`、`hooks`、`skills`、`plugin*`、`connectors` | 待开始 |
| 7 | app-server、多端 SDK 与多智能体 | `app-server`、`app-server-protocol`、`app-server-daemon`、`exec-server`、`core/src/agent`、`sdk/python` | 待开始 |
| 8 | 工程化收尾（可选） | `otel`、`analytics`、`doctor`/`update`、`codex-cli` npm 包装、完整测试体系 | 待开始 |

---

## 阶段 1：最小对话闭环（已完成）

**目标**：跑通原项目的主干——用户输入通过提交队列进入 `Session`，`run_turn` 组装 `Prompt`，`ModelClient` 调用 Responses API（HTTP + SSE），事件流回传文本增量并结束 turn。

**范围**
- 配置：`$CODEX_HOME/config.toml`、`model` / `model_provider` / `model_providers` / `base_instructions`、`-c key=value` 覆盖、内置 `openai` provider。
- 协议：`EventMsg`（`session_configured` / `turn_started` / `agent_message_content_delta` / `agent_message` / `token_count` / `error` / `turn_complete`）、`ResponseItem`、`UserInput::Text`。
- 核心：`ThreadManager` → `CodexThread` → `Session`（提交队列 + 事件队列 + `submission_loop`）→ `run_turn` → `run_sampling_request`；`ModelClientSession.build_responses_request` / `stream_responses_http`。
- 前端：`codex exec`（human / `--json` 两种输出）。

**验收**：`pnpm test`（14 项通过）、`pnpm demo`、`pnpm codex exec "..."`。

详见 `docs/stage-01.md`。

## 阶段 2：工具系统与执行闭环（已完成）

**目标**：把「纯文本对话」升级为「Agent 工具循环」——模型返回 `function_call` 后，经 `ToolRouter`/`ToolRegistry`/`ToolCallRuntime` 执行本地工具，把 `function_call_output` 写回历史并再次采样，直到模型不再调用工具。

**实际交付范围**
- `protocol`：新增 `FunctionCall` / `FunctionCallOutput`、`AskForApproval`、`ReviewDecision`、`Op::ExecApproval`，以及 `ExecCommandBegin/OutputDelta/End`、`ExecApprovalRequest` 事件。
- `codex-api`：`ResponsesApiTool`，请求携带工具规格。
- `core/src/tools/`：`spec_plan.ts`、`registry.ts`、`router.ts`、`parallel.ts`、`approvals.ts`（安全命令白名单 + 审批请求）、`handlers/shell_spec.ts`（`exec_command`）、`handlers/exec_command.ts`（同步执行 + 事件 + 审批）、`handlers/apply_patch_spec.ts`、`handlers/apply_patch.ts`。
- `core/src/exec.ts`：子进程执行（流式 stdout/stderr、超时进程组终止、字节上限截断）。
- `apply-patch` 包：补丁解析（Add/Delete/Update/Move、`@@` 上下文、EOF）、`seek_sequence`、文件变更应用。
- 审批：`approval_policy`（`untrusted` / `on-request` / `never`）+ `-a/--ask-for-approval`；`untrusted` 非白名单命令触发 `ExecApprovalRequest`，经 `Op::ExecApproval` 回复；非 TTY/JSON 自动拒绝。
- `run_sampling_request` 工具循环；`submission_loop` 非阻塞启动 turn 以处理审批提交。
- 未包含：补丁 diff 事件（`TurnDiff`）、旁路沙箱（阶段 3）、PTY 会话式 `exec_command`。

**验收**：`pnpm test`（29 项通过）、`pnpm demo`（脚本化 mock 演示 `exec_command` 工具闭环）、`pnpm codex exec "...`（mock 或真实模型）。

详见 `docs/stage-02.md`。

## 阶段 3：沙箱、审批与执行策略

**目标**：给工具执行加上与原项目一致的「权限与隔离」层。

**范围**
- `protocol/src/{permissions,sandbox}.ts`：`SandboxPolicy`、`SandboxType`（`MacosSeatbelt` / `LinuxSeccomp` / `WindowsRestrictedToken` / `WindowsMxc` / `None`）。
- `sandboxing` 包：平台探测与策略转换；Linux 优先调用系统 `bwrap`（或说明降级路径）、macOS 调用 `sandbox-exec`（Seatbelt profile）；纯 TS 无法实现内核级隔离的部分明确标注限制。
- `execpolicy` 包：规则文件解析与命令前缀匹配（`Allow` / `Deny` 决策）。
- `network-proxy`：域名白名单/黑名单与网络策略判定（TS 下可先实现策略判定 + 代理环境变量注入，完整代理转发按需）。
- Guardian 审批评审：规则版 + 可选模型评审（对应 `guardian` 模块的简化形态）。

**验收**：默认沙箱下写工作区外文件被拒；`--sandbox danger-full-access`（或配置）下放行；`execpolicy` 规则可拦截指定命令。

## 阶段 4：持久化、历史与上下文管理

**目标**：让会话可恢复、可 Fork，并具备上下文压缩能力。

**范围**
- `rollout` 包：会话 JSONL 落盘（`$CODEX_HOME/sessions/...`），记录用户/助手/工具事件；`codex resume` / `fork` / `archive` / `delete`。
- `history` + `context_manager`：历史裁剪、token 估算、`token_count` 精确化。
- `compact`：自动压缩（接近上下文窗口阈值时生成摘要替换历史）与手动 `/compact`。
- `agents_md`：读取项目 `AGENTS.md` 并注入系统上下文。
- `state`：线程元数据 SQLite（或 JSON 索引，视依赖取舍）索引会话列表。

**验收**：执行两轮后退出，`codex resume` 能继续同一会话；触发 compact 后历史变短且对话连贯。

## 阶段 5：TUI 交互界面

**目标**：实现 `codex` 默认的交互式体验，替代 `codex exec` 的一次性模式。

**范围**
- `tui` 包：终端 raw mode、全屏/行内渲染、输入编辑（光标、历史、多行）、流式文本与 Markdown/代码块渲染、工具调用与 diff 展示。
- 事件循环：`next_event` + 键盘事件并发处理；取消（Esc / Ctrl-C）对应 `Op::Interrupt`。
- 审批交互：命令审批弹窗（同意/拒绝/始终允许）、计划模式确认。
- 斜杠命令：`/model`、`/new`、`/compact`、`/status`、`/quit` 等（按原项目 `slash_commands.md` 逐批实现）。
- CLI：无子命令默认进入 TUI；`codex resume/fork` 选择器。

**验收**：`pnpm codex` 进入交互界面，可多轮对话、取消生成、执行工具并审批。

## 阶段 6：扩展体系（MCP / Hooks / Skills / Plugins）

**目标**：复现原项目的扩展能力主干。

**范围**
- `codex-mcp` / `rmcp-client`：MCP 客户端（stdio JSON-RPC：initialize、tools/list、tools/call）、工具动态注册（`mcp__<server>__<tool>` 命名）、`codex mcp` 管理命令。
- Hooks：`SessionStart` / `PreToolUse` / `PostToolUse` 等生命周期钩子（配置文件加载与执行）。
- Skills：目录扫描、`SKILL.md` 解析与按需注入；`AGENTS.md` 之外的技能体系。
- Plugins / Connectors：插件清单、启用/禁用；连接器工具（可先做本地可用子集）。
- `tool_search`：工具过多时的延迟暴露与检索（对应 `handlers/tool_search`）。

**验收**：配置一个本地 mock MCP server，模型可通过 MCP 工具调用；配置 hook 能在工具执行前后触发命令。

## 阶段 7：app-server、多端 SDK 与多智能体

**目标**：对齐当前版本的进程架构与多端能力。

**范围**
- `app-server-protocol` + `app-server`：JSON-RPC 协议（`thread/start`、`turn/start`、`thread/read` 等请求 + 通知），支持 stdio / unix socket 传输。
- 进程内客户端与 `exec` 改造：把阶段一的 `exec` 从直连 core 改为经 app-server 客户端发送 `thread/start` / `turn/start`（与原项目 v0.180 一致）。
- `exec-server`：环境与能力发现（先做本地环境）。
- 多智能体：`core/src/agent` —— `spawn_agent` / `send_message` / `wait_agent` / `close_agent` 工具与子线程管理，`AgentControl`、消息板。
- SDK：Python/TS 客户端调用 app-server JSON-RPC；`codex mcp` 将 Codex 暴露为 MCP server。
- 计划模式（`plan` 工具与 `PlanUpdate` 事件）、`review` 子命令（代码评审提示流程）。

**验收**：`codex app-server` 启动后可用脚本完成 thread/turn 全流程；`exec` 通过 app-server 跑通既有测试；子代理可被派生并回收结果。

## 阶段 8：工程化收尾（可选）

**目标**：补齐产品化细节，形成完整闭环。

**范围**
- 可观测性：结构化日志、OTel 追踪（简化导出）、用量统计。
- `doctor` / `update` / `features` / `login`（API Key 与最小登录存储）。
- npm 包装器（对应 `codex-cli/`：按平台分发预编译产物）、`build` 脚本。
- 测试体系：单元测试 + mock 服务器集成测试 + 端到端脚本；与阶段一至七的回归清单。

**验收**：`pnpm build && pnpm test && pnpm demo` 全绿，生成可分发产物。

---

## 学习建议

1. 每个阶段先读对应报告（`docs/stage-XX.md`）中的「调用链路」与「文件对应关系」，再对照原项目源码看差异。
2. 阶段 1 是后续所有阶段的骨架：`Session` 的提交队列/事件队列、`run_turn` 的采样循环、`EventMsg` 事件流会一直沿用。
3. 遇到与原项目不一致处，先判断是「刻意简化」还是「TS 运行环境限制」：前者会在后续阶段补齐，后者会在阶段报告的「无法完全复现」小节说明。
