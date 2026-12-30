# codex-ts

A staged TypeScript re-implementation of [`openai/codex`](https://github.com/openai/codex) (`rust-v0.180.0`), built from scratch for learning how a terminal coding agent is architected.

> 这是学习型复现项目：目录/文件/函数名尽量与原项目保持一致，每阶段只实现当前链路的代码。
> 完整路线见 [`docs/ROADMAP.md`](docs/ROADMAP.md)，各阶段报告见 `docs/stage-XX.md`。

## 当前进度

- ✅ **阶段 1**：最小对话闭环（CLI → 配置 → Session/Turn → ModelClient → Responses SSE → 事件流）——见 [`docs/stage-01.md`](docs/stage-01.md)
- ✅ **阶段 2**：工具系统与执行闭环（`exec_command` / `apply_patch`、工具循环、最小审批）——见 [`docs/stage-02.md`](docs/stage-02.md)
- ⏳ 阶段 3：沙箱、审批与执行策略
- ⏳ 阶段 4：持久化、历史与上下文管理
- ⏳ 阶段 5：TUI 交互界面
- ⏳ 阶段 6：MCP / Hooks / Skills / Plugins
- ⏳ 阶段 7：app-server、多端 SDK 与多智能体
- ⏳ 阶段 8：工程化收尾

## 目录结构

```
codex-ts/
├── packages/
│   ├── protocol/     # 对应 codex-rs/protocol：事件与数据结构
│   ├── codex-api/    # 对应 codex-rs/codex-api：Responses 请求与 SSE 解析
│   ├── apply-patch/  # 对应 codex-rs/apply-patch：*** Begin Patch 补丁解析与应用
│   ├── core/         # 对应 codex-rs/core：配置、ModelClient、Session/Turn、exec、tools/*
│   ├── exec/         # 对应 codex-rs/exec：非交互执行与事件输出/审批交互
│   └── cli/          # 对应 codex-rs/cli：命令行入口
├── scripts/         # mock Responses API 与 demo（非原项目代码）
└── docs/            # 路线图与阶段报告
```

## 快速开始

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm demo          # 无 API Key，使用内置 mock Responses API 跑通整条链路（含工具闭环）
```

### 使用真实 OpenAI 模型

```bash
export OPENAI_API_KEY=sk-...
pnpm codex exec "用一句话介绍你自己"
pnpm codex exec --json "hello"          # JSONL 事件输出
echo "hello" | pnpm codex exec          # 从 stdin 读取 prompt
pnpm codex exec -a untrusted "列出文件" # 非白名单命令需在 TTY 下审批（非 TTY 自动拒绝）
```

### 审批策略

`approval_policy` 可选 `untrusted` / `on-request`（默认）/ `never`，对应 CLI 的 `-a/--ask-for-approval`：

- `untrusted`：只读安全白名单（如 `ls` / `cat` / `echo`）直接执行，其余命令先发 `ExecApprovalRequest`，等待 `Op::ExecApproval`；
- `on-request` / `never`：阶段二（尚无沙箱）下直接执行。

### 配置

读取 `$CODEX_HOME/config.toml`（默认 `~/.codex/config.toml`）：

```toml
model = "gpt-6.3-astra"
model_provider = "openai"
# 或自定义 provider：
# model_provider = "local"
# [model_providers.local]
# base_url = "http://127.0.0.1:8787/v1"
# wire_api = "responses"
```

命令行 `-c key=value` 会覆盖配置文件（可重复）：

```bash
pnpm codex exec -c model_provider=local \
  -c "model_providers.local.base_url=http://127.0.0.1:8787/v1" \
  "hello"
```

## 设计约定

- 文件名 `snake_case.ts`、函数 `snake_case`、类型 `PascalCase`，均与原 Rust 项目对应。
- JSON 事件与字段保持 `snake_case`，与原项目 serde 序列化格式一致。
- 各包通过 `index.ts` 导出（对应原项目 `lib.rs` / `mod.rs`）。
