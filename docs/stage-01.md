# 阶段 1 报告：最小对话闭环

基准版本：`openai/codex` `rust-v0.180.0`（commit `cc8ab2e`）

## 1. 本阶段目标与范围

**目标**：用 TypeScript 复现原项目最核心的一条链路——用户输入进入 `Session` 提交队列，`run_turn` 组装 `Prompt`，`ModelClient` 通过 HTTP+SSE 调用 OpenAI Responses API，流式文本以 `EventMsg` 事件回传，直到 `turn_complete` 结束。

**已实现（本阶段范围内）**
- CLI 子命令 `codex exec`（含别名 `e`）、`--version`、`--help`、`-m/--model`、`-c key=value`、`--json`、stdin 管道输入。
- 配置加载：`$CODEX_HOME/config.toml`、内置 `openai` provider、自定义 `model_providers`、`-c` 覆盖、`base_instructions`。
- 协议类型（子集）：`EventMsg` 7 种事件、`ResponseItem` 2 种形态（message / reasoning）、`UserInput::Text`、`TokenUsage`。
- 模型客户端：`build_responses_request`、`stream_responses_http`、SSE 解析（`process_sse` / `process_responses_event`）。
- 核心引擎：`ThreadManager` → `CodexThread` → `Session`（提交通道 + 事件通道 + `submission_loop`）→ `run_turn` → `run_sampling_request`；多轮历史累积；token 累计。
- 前端输出：`EventProcessorWithHumanOutput`（流式文本）、`EventProcessorWithJsonOutput`（JSONL 事件）。
- 测试与演示：14 个单测/集成测试、本地 mock Responses API、`pnpm demo` 端到端脚本。

**本阶段刻意不做**：工具调用、审批、沙箱、TUI、持久化、压缩、MCP/Hooks/Skills、app-server、多智能体、重试/WebSocket 传输。

## 2. 新增功能

| 能力 | 说明 |
|---|---|
| 非交互式对话 | `codex exec "prompt"` 调用模型并流式打印回复 |
| 事件流输出 | `--json` 逐行输出协议事件（`session_configured` / `turn_started` / 增量 / 完成等） |
| 多轮历史 | 同一线程内多次输入，历史（user / assistant）自动累积并随下次请求发送 |
| 配置系统 | `config.toml` + `-c` 覆盖 + 内置/自定义 provider + 环境变量 API Key |
| 离线可验证 | 内置 mock Responses API，可无 Key 演示与测试 |
| 错误透传 | HTTP 错误/流错误转为 `error` 事件 + 带 `error` 的 `turn_complete`，退出码 1 |

## 3. 新增文件与模块

### `packages/protocol`（对应 `codex-rs/protocol`）
| 文件 | 内容 |
|---|---|
| `src/index.ts` | 模块导出 |
| `src/protocol.ts` | `Event` / `EventMsg` / `ErrorEvent` / `TurnStartedEvent` / `TurnCompleteEvent` / `AgentMessageEvent` / `AgentMessageContentDeltaEvent` / `TokenUsage` / `TokenUsageInfo` / `TokenCountEvent` / `SessionConfiguredEvent` |
| `src/models.ts` | `ContentItem`、`ResponseItem`（message / reasoning）、`input_text`、`message_item` |
| `src/user_input.ts` | `UserInput`（仅 `text`） |
| `src/openai_models.ts` | `ModelInfo`、`DEFAULT_MODEL`、`model_info_for_slug` |

### `packages/codex-api`（对应 `codex-rs/codex-api`）
| 文件 | 内容 |
|---|---|
| `src/index.ts` | 模块导出 |
| `src/common.ts` | `Reasoning`、`ResponsesApiRequest`、`ResponseEvent`（子集） |
| `src/error.ts` | `ApiError`（stream / http / api） |
| `src/sse/responses.ts` | `ResponsesStreamEvent`、`process_responses_event`、`process_sse` |

### `packages/core`（对应 `codex-rs/core`）
| 文件 | 内容 |
|---|---|
| `src/index.ts` | 模块导出 |
| `src/config.ts` | `Config`、`ConfigOverrides`、`ModelProviderInfo`、`find_codex_home`、`load_config` |
| `src/client.ts` | `ModelClient`、`ModelClientSession`（`stream` / `build_responses_request` / `stream_responses_http`） |
| `src/client_common.ts` | `Prompt`、`BaseInstructions` |
| `src/thread_manager.ts` | `ThreadManager`（`new` / `start_thread`） |
| `src/codex_thread.ts` | `CodexThread`（`submit_turn_input` / `next_event` / `shutdown_and_wait`） |
| `src/session/index.ts` | session 模块导出（对应 `session/mod.rs`） |
| `src/session/session.ts` | `Session`（`spawn` / `submit_turn_input` / `next_event` / `send_event` / 历史 / token 累计 / `shutdown_and_wait`） |
| `src/session/submission.ts` | `Submission`、`SubmissionOp`、`TurnInput`、`TurnInputRequest`、`TurnInputSubmission` |
| `src/session/handlers.ts` | `submission_loop`、`handle_submission`、`handle_turn_input` |
| `src/session/turn.ts` | `run_turn`、`build_prompt`、`run_sampling_request` |
| `src/session/turn_context.ts` | `TurnContext` |
| `src/prompts/base_instructions.ts` | 精简版基础指令 |
| `src/utils/async_queue.ts` | 异步队列（替代 `async-channel`） |
| `src/utils/toml.ts` | 极简 TOML 解析（替代 `toml` crate） |

### `packages/exec`（对应 `codex-rs/exec`）
| 文件 | 内容 |
|---|---|
| `src/lib.ts` | `Cli`、`run_main` |
| `src/event_processor.ts` | `EventProcessor` 接口 |
| `src/event_processor_with_human_output.ts` | 人类可读输出 |
| `src/event_processor_with_jsonl_output.ts` | JSONL 输出 |

### `packages/cli`（对应 `codex-rs/cli`）
| 文件 | 内容 |
|---|---|
| `src/main.ts` | `main`、`dispatch_cli`、`parse_exec_args` |

### 测试与脚本（原项目无对应）
| 文件 | 内容 |
|---|---|
| `scripts/mock-responses-server.ts` | Mock Responses API（SSE），供演示/测试 |
| `scripts/demo.ts` | 端到端演示脚本 |
| `packages/codex-api/tests/sse.test.ts` | SSE 解析与事件映射测试 |
| `packages/core/tests/config.test.ts` | TOML / 配置加载测试 |
| `packages/core/tests/turn.test.ts` | 单轮、多轮、HTTP 错误链路测试 |
| `packages/cli/tests/exec.test.ts` | CLI 参数、human / json 输出测试 |
| 根配置 | `package.json`、`pnpm-workspace.yaml`、`tsconfig.json`、`README.md`、`docs/` |

## 4. 文件对应关系（Rust → TypeScript）

| 原项目文件 | 复现文件 | 说明 |
|---|---|---|
| `codex-rs/protocol/src/protocol.rs` | `packages/protocol/src/protocol.ts` | 仅保留阶段一事件子集；`Op` 尚未引入（阶段二/五需要时再加） |
| `codex-rs/protocol/src/models.rs` | `packages/protocol/src/models.ts` | `ResponseItem`/`ContentItem` 子集（仅 message / reasoning）+ `input_text` / `message_item` 构造器 |
| `codex-rs/protocol/src/user_input.rs` | `packages/protocol/src/user_input.ts` | 仅 `Text` 变体（省略 `text_elements`） |
| `codex-rs/protocol/src/openai_models.rs` | `packages/protocol/src/openai_models.ts` | `ModelInfo` 简化（slug + context_window） |
| `codex-rs/protocol/src/error.rs` | （本阶段未复现） | 阶段一错误用 `Error` / `ApiError` 直接表达；需要错误分类（`CodexErr` 变体）时在工具/沙箱阶段引入 |
| `codex-rs/codex-api/src/common.rs` | `packages/codex-api/src/common.ts` | 请求结构与 `ResponseEvent` 子集 |
| `codex-rs/codex-api/src/error.rs` | `packages/codex-api/src/error.ts` | `ApiError` 简化 |
| `codex-rs/codex-api/src/sse/responses.rs` | `packages/codex-api/src/sse/responses.ts` | `process_responses_event` 同名；`process_sse` 由 channel 改为 AsyncGenerator |
| `codex-rs/core/src/config/mod.rs` + `config` crate | `packages/core/src/config.ts` | 合并为单文件；`find_codex_home` / `load_config` 同名 |
| `codex-rs/core/src/client.rs` | `packages/core/src/client.ts` | `ModelClient` / `ModelClientSession`，`build_responses_request` / `stream_responses_http` 同名；仅 HTTP+SSE |
| `codex-rs/core/src/client_common.rs` | `packages/core/src/client_common.ts` | `Prompt` / `BaseInstructions` 子集 |
| `codex-rs/core/src/thread_manager.rs` | `packages/core/src/thread_manager.ts` | `ThreadManager::new` / `start_thread` |
| `codex-rs/core/src/codex_thread.rs` | `packages/core/src/codex_thread.ts` | 线程句柄最小面 |
| `codex-rs/core/src/session/mod.rs` + `session/session.rs` | `packages/core/src/session/session.ts` | `Session::spawn` / `submit_turn_input` / `next_event` / `send_event` / `shutdown_and_wait`；`SessionIo` 简化进 `Session` |
| `codex-rs/core/src/session/submission.rs` | `packages/core/src/session/submission.ts` | `Submission` / `SubmissionOp`（仅 `turn_input`） |
| `codex-rs/core/src/session/handlers.rs` | `packages/core/src/session/handlers.ts` | `submission_loop`；`handle_turn_input` 对应 TurnInput admit + task 启动的简化 |
| `codex-rs/core/src/session/turn.rs` | `packages/core/src/session/turn.ts` | `run_turn` / `build_prompt` / `run_sampling_request` 同名 |
| `codex-rs/core/src/session/turn_context.rs` | `packages/core/src/session/turn_context.ts` | `TurnContext` 极简子集 |
| `codex-rs/prompts/src/model_instructions.rs` + 模板 | `packages/core/src/prompts/base_instructions.ts` | 使用精简系统提示，见差异说明 |
| `codex-rs/exec/src/lib.rs` | `packages/exec/src/lib.ts` | `run_main` 同名（`Cli` 字段为子集） |
| `codex-rs/exec/src/event_processor.rs` | `packages/exec/src/event_processor.ts` | 接口收敛为 `process_event` |
| `codex-rs/exec/src/event_processor_with_human_output.rs` | `packages/exec/src/event_processor_with_human_output.ts` | 同类名，输出样式简化 |
| `codex-rs/exec/src/event_processor_with_jsonl_output.rs` | `packages/exec/src/event_processor_with_jsonl_output.ts` | 同类名 `EventProcessorWithJsonOutput` |
| `codex-rs/cli/src/main.rs` | `packages/cli/src/main.ts` | `main` / `dispatch_cli` 同名；手写解析替代 clap |
| 各 `src/lib.rs` / `mod.rs` | 各 `src/index.ts` | TS 模块导出入口 |
| （Rust 依赖 `async-channel`） | `packages/core/src/utils/async_queue.ts` | 替代实现 |
| （Rust 依赖 `toml` crate） | `packages/core/src/utils/toml.ts` | 替代实现（子集） |
| （无） | `scripts/mock-responses-server.ts`、`scripts/demo.ts` | 测试/演示辅助，非原项目代码 |

## 5. 调用链路

### 5.1 启动与分发

```
pnpm codex exec "你好"
└─ packages/cli/src/main.ts          main(argv)
   └─ dispatch_cli(argv)             case "exec"
      └─ parse_exec_args(...)        生成 ExecCli { prompt, model, json, config_overrides }
         └─ @codex-ts/exec run_main(cli)
```

### 5.2 配置与线程创建

```
run_main
├─ core/config.ts  load_config(overrides, process.cwd())
│  ├─ find_codex_home()             CODEX_HOME || ~/.codex
│  ├─ 读取 config.toml（utils/toml.ts parse_toml）
│  ├─ apply_raw_overrides()         -c 覆盖（先 TOML 解析，失败则裸字符串）
│  └─ 合并内置 openai provider + config 自定义 provider
├─ exec 选择 EventProcessor（human / json）
├─ core/thread_manager.ts  ThreadManager.new(config)
│  └─ core/client.ts  new ModelClient(config)     解析 provider 与 env_key API Key
└─ ThreadManager.start_thread()
   └─ session/session.ts  Session.spawn({ config, model_client })
      ├─ 创建 tx_sub / rx_event 队列
      ├─ 启动 handlers.ts submission_loop(sess, tx_sub)   （后台任务）
      └─ 推送 EventMsg::SessionConfigured
```

### 5.3 一次 turn（核心链路）

```
thread.submit_turn_input([UserInput::Text])
└─ Session.submit_turn_input
   └─ tx_sub.push(Submission { id, op: { kind: "turn_input", request, reply } })
      └─ (后台) submission_loop 取出 Submission
         └─ handle_submission → handle_turn_input
            ├─ turn_id = randomUUID(); op.reply({ turn_id })     ← 调用方 await 返回
            ├─ 构建 TurnContext { sub_id, config, cwd, model_info, base_instructions }
            ├─ send_event(TurnStarted)
            ├─ model_client.new_session() → ModelClientSession
            └─ run_turn(sess, turn_context, input, client_session)
               ├─ record_items(user message)                 历史写入
               ├─ build_prompt(history, turn_context)        Prompt { input, tools: [], base_instructions }
               └─ run_sampling_request
                  ├─ client_session.stream(prompt, model_info)
                  │  └─ stream_responses_http(prompt, model_info)
                  │     ├─ build_responses_request            拼 developer 指令 + input；tool_choice=auto; store=false
                  │     ├─ fetch POST {base_url}/responses    Authorization: Bearer <env_key>
                  │     └─ codex-api process_sse(response.body)
                  │        └─ process_responses_event          映射 ResponseEvent
                  ├─ created                  → 忽略
                  ├─ output_text_delta        → send_event(AgentMessageContentDelta)
                  ├─ output_item_done         → record_items(item)
                  │                             └─ assistant message → send_event(AgentMessage)
                  └─ completed                → record_token_usage → send_event(TokenCount)
            └─ send_event(TurnComplete { turn_id, last_agent_message })
```

### 5.4 事件消费与退出

```
exec run_main 循环
└─ thread.next_event() → Session.next_event() → Event { id: 当前 submission id, msg }
   └─ EventProcessor.process_event(msg)
      ├─ EventProcessorWithHumanOutput → stdout 写增量文本 / 结束时换行
      └─ EventProcessorWithJsonOutput  → stdout 写一行 JSON
   └─ 遇到 TurnComplete 跳出
└─ thread.shutdown_and_wait()
   ├─ tx_sub.close() → submission_loop for-await 结束
   └─ rx_event.close()
└─ 返回退出码（0 成功 / 1 error）
```

## 6. 功能触发命令与入口

| 入口 | 命令 | 说明 |
|---|---|---|
| 离线演示 | `pnpm demo` | 启动 mock Responses API + 子进程运行 human/json 两次 exec |
| 真实模型 | `OPENAI_API_KEY=sk-... pnpm codex exec "你好"` | 调用默认 `openai` provider |
| JSONL 事件 | `pnpm codex exec --json "你好"` | 逐行输出 `EventMsg` |
| 指定模型 | `pnpm codex exec -m gpt-6.3-astra "..."` | 等价 `-c model=...` |
| 配置覆盖 | `pnpm codex exec -c model_provider=local -c model_providers.local.base_url="http://127.0.0.1:8787/v1" -c model_providers.local.wire_api=responses "..."` | `-c` 可重复 |
| 管道输入 | `echo "hello" \| pnpm codex exec` | 无 prompt 参数时读 stdin |
| 版本/帮助 | `pnpm codex --version` / `pnpm codex --help` | |
| 类型检查 | `pnpm typecheck` | `tsc --noEmit` |
| 测试 | `pnpm test` | 14 项测试（node:test + tsx） |
| Mock 服务器 | `tsx scripts/mock-responses-server.ts` | 监听 8787，可配合 `-c` 手动调试 |

可直接在 `$CODEX_HOME/config.toml` 配置自定义 provider（mock 示例）：

```toml
model_provider = "local"
model = "gpt-6.3-astra"

[model_providers.local]
base_url = "http://127.0.0.1:8787/v1"
wire_api = "responses"
```

## 7. 与原项目的实现差异

1. **运行时与并发模型**：Rust `tokio` 多任务 → Node 单线程事件循环；`async_channel`/`oneshot` → `AsyncQueue` + Promise 回调。语义一致（有界/无界差异未体现）。
2. **当前上游 exec 经 app-server 协议运行**：`rust-v0.180.0` 的 `exec` 通过 `AppServerClient` 发送 `thread/start`、`turn/start`，由内嵌/守护进程运行会话（`exec/src/lib.rs` 已不直接持有 `ThreadManager`）。阶段一为聚焦核心引擎，`exec` 直接调用 `core` 的 `ThreadManager`；阶段七引入 app-server 层并对齐。
3. **缺少 `Op` 与中断**：原协议有 `Op`（`Interrupt`、实时对话等）及 `Op::Interrupt` 处理；阶段一只有 `SubmissionOp::TurnInput`，不支持取消正在进行的 turn（后续 TUI 阶段随用户交互加入）。
4. **传输能力**：仅 HTTP + SSE。未实现 WebSocket（v2 responses ws）、连接预 warm、`x-codex-turn-state` 粘性路由、重试与回退（`responses_retry`）、空闲超时、401 鉴权刷新、代理与自定义 HTTP 客户端配置。
5. **配置系统**：只解析 `model` / `model_provider` / `model_providers.{name,base_url,env_key,wire_api}` / `base_instructions` / `cwd`。未实现：配置分层（managed/profile/session flags）、`requirements.toml`、feature flags、profile v2、环境变量 `OPENAI_BASE_URL`、`model_reasoning_effort` 等其余字段；TOML 为自写子集解析（原用 `toml` crate），不支持多行字符串、`[[array of tables]]`、日期等。
6. **鉴权**：只支持 `env_key` 环境变量中的 API Key（Bearer）。未实现 ChatGPT OAuth 登录、keyring 存储、token 刷新、`~/.codex/auth.json`。
7. **模型信息**：`ModelInfo` 只保留 `slug` 与 `context_window`，默认推理强度固定 `low`；未复刻 `models-manager` 模型目录、模型能力探测（输入模态、工具模式、verbosity 等），不发送 `client_metadata`、`originator` 头、`service_tier`、`prompt_cache_key`。
8. **Prompt 与上下文**：基础指令为精简常量（约 10 行），原项目是模型目录下发的完整模板（数百行，含工具规范、审批/沙箱行为、计划与最终输出格式等）；未注入 cwd/shell/日期等环境上下文，未处理 `AGENTS.md`、skills、plugins。
9. **Turn 执行简化**：提交串行逐个 await 处理（原项目支持 steer、排队、取消、后台任务调度）；无 hooks、无自动压缩、无 token 预算、无审批、无沙箱、无工具、无 `turn_diff_tracker`、无 rollout 持久化；出错时直接 `error` + 失败 `turn_complete`（原项目还有重试、错误分类 `CodexErrorInfo`、`TurnAborted` 等）。
10. **事件协议子集**：`EventMsg` 只实现 7 种；`TurnInputRequest` 简化为 `{ input: { type: "user_input", content } }`（原包含 `thread_settings`、`start` 选项、`trace`、`additional_context` 等）；`TurnInputSubmission` 仅 `Started { turn_id }` 形态；`SessionConfigured` 只带 5 个字段；`AgentMessageContentDelta` 的 `item_id` 由本地随机生成（原为服务端 item.id，后续阶段在消费 `response.output_item.added` 后可对齐）；不转发 reasoning 增量事件（reasoning item 仅入历史）。
11. **`item_done` 处理**：`output_item_done` 直接把整个 item 写入历史并解析 assistant 文本；未做原项目的 `stream_events_utils` 中对 item 的规范化/过滤/多模态处理。
12. **输出层**：human 输出无配色、无配置摘要、无 token 统计打印；JSONL 直接输出 `EventMsg`（原项目输出经过 app-server notification 映射后的 codex exec 事件结构）；未实现 `--output-last-message`、`--output-schema`、`--color`、`--ephemeral` 等 exec 选项。
13. **CLI**：手写参数解析（原为 clap）；仅 `exec`（别名 `e`）、`--version`、`--help`；无子命令时打印用法并返回 1（原默认进入 TUI）；`login`、`mcp`、`resume`、`fork`、`sandbox`、`app-server` 等子命令后续阶段实现。
14. **代码结构**：`SessionIo` 合并进 `Session`；`handlers.ts` 的 `handle_turn_input` 合并了 TurnInput admit 与常规任务启动；`config` 目录合并为单文件；`utils/toml.ts`、`utils/async_queue.ts` 为替代依赖的辅助实现；导出文件统一为 `index.ts`（原为 `lib.rs` / `mod.rs`）。
15. **测试数量与范围**：14 项测试覆盖 SSE、配置、turn 链路、CLI 输出；原项目 workspace 有大量单元/集成/快照测试，未逐一复刻。

## 8. 无法完全复现的部分及原因

| 项 | 原因 |
|---|---|
| 私有/云端协议细节（ChatGPT 登录、statsig、遥测、模型目录服务、backend API） | 与 OpenAI 线上服务耦合，且需要账号态；学习项目用「API Key + 公开 Responses API」即可覆盖核心链路，云端能力留待后续按需简化 |
| WebSocket 传输、sticky routing、连接预热 | 依赖服务端 `previous_response_id`/turn-state 等协同行为，行为细节难以离线验证；先保证 HTTP+SSE 主链路正确 |
| 完整提示词模板与工具行为规范 | 属于模型行为调优后的产品资产（且随模型目录下发），直接复制对学习无益；阶段二引入工具后会按需补写对应规范段落 |
| 内核级沙箱（Linux seccomp/bwrap、macOS Seatbelt、Windows Restricted Token/MXC） | 纯 TypeScript 无法执行内核级隔离；阶段三将通过调用 `bwrap` / `sandbox-exec` 等系统工具实现「策略执行」的近似，纯 TS 环境（如 Windows）只能模拟策略选择与审批 |
| 原项目 `app-server` 常驻守护进程、远程控制、多处 worker 线程 | 属于进程架构与部署形态，超出一阶段最小闭环；阶段七专门复现 |
| clap 的完整参数兼容性（短选项合并、帮助排版、shell completion） | 手写解析只覆盖本阶段用到的参数形式；完整兼容价值低 |
| `unwrap`/借用检查器级的内存与并发安全保证 | 语言特性差异；TS 侧以单线程事件循环与不可变数据拷贝（如 get_history 返回副本）近似 |
| 原项目的全部 crate（150+，如 mermaid、code-mode、realtime-webrtc、v8-poc 等） | 多数属于长期实验/专项功能，不在主干学习路径；路线图按「主干优先」裁剪 |

## 9. 验证结果

- `pnpm typecheck`：通过（tsc --noEmit，strict）。
- `pnpm test`：14 项全部通过（SSE 解析 4 项、配置 3 项、turn 链路 3 项、CLI 4 项）。
- `pnpm demo`：mock SSE 服务器下，human 输出 `Mock reply to: 用一句话介绍 Codex 的职责`；`--json` 输出 7 条事件（session_configured / turn_started / 4×delta / agent_message / token_count / turn_complete），退出码 0。
- 多轮测试验证了第二次请求的 `input` 顺序为：`developer(基础指令) → user(first) → assistant(reply-1) → user(second)`，且累计 token 正确叠加。

## 10. 下一阶段预告（阶段 2：工具系统与执行闭环）

- 开启 `function_call` / `function_call_output`，新增 `exec_command` 与 `apply_patch` 两个工具；
- 新增 `core/src/tools/{spec_plan,registry,router,parallel}.ts` 与 `core/src/exec.ts`；
- `run_sampling_request` 从单次采样改为「采样 → 工具调用 → 结果回填 → 再采样」循环；
- 最小审批与执行事件（`ExecCommandBegin/OutputDelta/End`）打通到 exec 输出。
