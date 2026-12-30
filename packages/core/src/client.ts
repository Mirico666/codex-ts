// 对应 codex-rs/core/src/client.rs（阶段一子集）。
//
// 原项目注释要点：
//   - ModelClient 生命周期与 Session 一致，保存稳定配置（鉴权、provider 选择、会话 id）。
//   - ModelClientSession 按 turn 创建，复用同一 Responses 连接并流式读取一个或多个响应。
//   - 原实现支持 SSE 与 WebSocket 双传输、连接预热、重试与回退；阶段一仅实现
//     HTTP + SSE 路径（`stream` 直接落到 `stream_responses_http`），其余在后续阶段补齐。

import {
  ApiError,
  process_sse,
  type Reasoning,
  type ResponseEvent,
  type ResponsesApiRequest,
} from "@codex-ts/codex-api";
import type { ModelInfo, ResponseItem } from "@codex-ts/protocol";
import type { Config, ModelProviderInfo } from "./config";
import type { Prompt } from "./client_common";

/** 阶段一固定的推理强度，对应 models.json 中默认的 default_reasoning_level = "low"。 */
const DEFAULT_REASONING_EFFORT = "low";

interface ModelClientState {
  provider: ModelProviderInfo;
  api_key: string | null;
}

/** 解析 provider 需要的 API Key；对应 model-provider-info 的 api_key()。 */
function resolve_api_key(provider: ModelProviderInfo): string | null {
  if (!provider.env_key) {
    return null;
  }
  const value = process.env[provider.env_key];
  if (!value || value.trim() === "") {
    throw new Error(
      `Missing environment variable: ${provider.env_key} is required for provider ${provider.name ?? "custom"}`,
    );
  }
  return value;
}

function resolve_provider(config: Config): ModelProviderInfo {
  const provider = config.model_providers[config.model_provider_id];
  if (!provider) {
    throw new Error(`model provider not found: ${config.model_provider_id}`);
  }
  return provider;
}

/**
 * 对应 client.rs 的 ModelClient。
 * 阶段一由 ThreadManager 为每个线程创建一个实例，再通过 new_session() 为每个 turn 建会话。
 */
export class ModelClient {
  private readonly state: ModelClientState;

  constructor(config: Config) {
    const provider = resolve_provider(config);
    this.state = {
      provider,
      api_key: resolve_api_key(provider),
    };
  }

  /** 对应 client.rs 的 new_session()。 */
  new_session(): ModelClientSession {
    return new ModelClientSession(this.state);
  }
}

/**
 * 对应 client.rs 的 ModelClientSession：一个 turn 内的模型请求会话。
 */
export class ModelClientSession {
  constructor(private readonly state: ModelClientState) {}

  /**
   * 对应 client.rs 的 stream()：流式发起一次模型请求。
   * 原项目优先尝试 Responses WebSocket，失败后回退 HTTP；阶段一只走 HTTP/SSE。
   */
  async *stream(
    prompt: Prompt,
    model_info: ModelInfo,
    signal?: AbortSignal,
  ): AsyncGenerator<ResponseEvent> {
    yield* this.stream_responses_http(prompt, model_info, signal);
  }

  /**
   * 对应 client.rs 的 build_responses_request()。
   * 关键点（与原实现一致）：
   *   1. 基础指令作为第一条 `message(role=developer, input_text)` 拼到 input 最前面；
   *   2. tool_choice = "auto"，parallel_tool_calls 跟随 prompt；
   *   3. store = false（不依赖服务端会话状态，历史由客户端维护）；
   *   4. include 包含 reasoning.encrypted_content。
   */
  build_responses_request(prompt: Prompt, model_info: ModelInfo): ResponsesApiRequest {
    const input: ResponseItem[] = [];
    if (prompt.base_instructions.text !== "") {
      input.push({
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: prompt.base_instructions.text }],
      });
    }
    input.push(...prompt.input);

    const reasoning: Reasoning = { effort: DEFAULT_REASONING_EFFORT };
    return {
      model: model_info.slug,
      stream: true,
      input,
      tools: prompt.tools.length > 0 ? prompt.tools : undefined,
      tool_choice: "auto",
      parallel_tool_calls: prompt.parallel_tool_calls,
      reasoning,
      store: false,
      include: ["reasoning.encrypted_content"],
    };
  }

  /**
   * 对应 client.rs 的 stream_responses_http()：POST {base_url}/responses 并解析 SSE。
   * 阶段一未实现重试、空闲超时与 WebSocket 传输。
   */
  async *stream_responses_http(
    prompt: Prompt,
    model_info: ModelInfo,
    signal?: AbortSignal,
  ): AsyncGenerator<ResponseEvent> {
    const request = this.build_responses_request(prompt, model_info);
    const base_url = (this.state.provider.base_url ?? "").replace(/\/+$/, "");
    if (base_url === "") {
      throw new Error("provider base_url is not configured");
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    };
    if (this.state.api_key) {
      headers["Authorization"] = `Bearer ${this.state.api_key}`;
    }

    let response: Response;
    try {
      response = await fetch(`${base_url}/responses`, {
        method: "POST",
        headers,
        body: JSON.stringify(request),
        signal,
      });
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        throw err;
      }
      throw ApiError.stream(`failed to send request: ${(err as Error).message}`);
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw ApiError.http(response.status, body);
    }
    if (!response.body) {
      throw ApiError.stream("response body is empty");
    }

    yield* process_sse(response.body);
  }
}
