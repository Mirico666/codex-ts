// 对应 codex-rs/codex-api/src/error.rs
//
// 原项目 ApiError 枚举包含 Stream / Request / Transport / ContentFilter / ResponseIncomplete 等变体。
// 阶段一使用「Error 子类 + kind」模拟其中的 Stream / Http / Api 三类。

export type ApiErrorKind = "stream" | "http" | "api";

export class ApiError extends Error {
  constructor(
    public readonly kind: ApiErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }

  static stream(message: string): ApiError {
    return new ApiError("stream", message);
  }

  static http(status: number, body: string): ApiError {
    return new ApiError("http", `unexpected status ${status}: ${body}`);
  }

  static api(message: string): ApiError {
    return new ApiError("api", message);
  }
}
