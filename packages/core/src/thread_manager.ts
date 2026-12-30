// 对应 codex-rs/core/src/thread_manager.rs（阶段一子集）。
//
// 原项目 ThreadManager 负责管理所有会话线程：创建、恢复、fork、子代理、共享鉴权与
// 模型目录、MCP 管理器等。阶段一仅提供最小能力：按 Config 新建一个线程。

import { ModelClient } from "./client";
import type { Config } from "./config";
import { CodexThread } from "./codex_thread";
import { Session } from "./session/session";

export class ThreadManager {
  private readonly config: Config;
  private readonly model_client: ModelClient;

  private constructor(config: Config, model_client: ModelClient) {
    this.config = config;
    this.model_client = model_client;
  }

  /** 对应 ThreadManager::new（原项目还接收 auth_manager、models_manager 等大量服务）。 */
  static new(config: Config): ThreadManager {
    return new ThreadManager(config, new ModelClient(config));
  }

  /** 对应 ThreadManager::start_thread：创建 Session 并包装成 CodexThread。 */
  async start_thread(): Promise<CodexThread> {
    const session = await Session.spawn({
      config: this.config,
      model_client: this.model_client,
    });
    return new CodexThread(session);
  }
}
