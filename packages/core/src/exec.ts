// 对应 codex-rs/core/src/exec.rs（阶段二子集）。
//
// 原项目 exec.rs 负责：构造子进程参数（shell 包装）、在沙箱中 spawn、聚合
// stdout/stderr、按字节上限截断、超时与进程组清理、流式回调。
// 阶段二不涉及沙箱（阶段三引入），因此简化为「直接 spawn + 采集输出 + 超时」：
//   ExecParams         -> exec(params)
//   输出聚合           -> aggregate_output / append_capped
//   结果收敛           -> finalize_exec_result
// 阶段三会把 sandbox 参数接回同一入口（process_exec_tool_call）。

import { spawn } from "node:child_process";

/** 默认输出上限（字节）：对齐原项目 shell 工具「有界输出」策略的简化值。 */
export const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
/** 默认命令超时（毫秒）。原项目默认为 10s 级别，这里取 30s 以免误杀普通构建命令。 */
export const DEFAULT_TIMEOUT_MS = 30_000;

/** 对应 exec.rs 的 ExecParams（阶段二子集）。 */
export interface ExecParams {
  /** argv：command[0] 为可执行文件，其余为参数（shell 包装由调用方构造）。 */
  command: string[];
  /** 工作目录。 */
  cwd: string;
  /** 追加/覆盖环境变量（默认继承 process.env）。 */
  env?: Record<string, string>;
  /** 超时毫秒数，缺省 DEFAULT_TIMEOUT_MS。 */
  timeout_ms?: number;
  /** 每个流保留的最大字节数，缺省 DEFAULT_MAX_OUTPUT_BYTES。 */
  max_output_bytes?: number;
  /** 流式输出回调：命令运行中每收到一块 stdout/stderr 就触发一次。 */
  on_output?: (stream: "stdout" | "stderr", chunk: Buffer) => void;
}

/** 对应 exec.rs 的 ExecResult（阶段二简化：合并 stdout/stderr 文本与状态）。 */
export interface ExecResult {
  exit_code: number;
  stdout: string;
  stderr: string;
  /** 合并后的输出（原项目 aggregate_output 的产物）。 */
  aggregated_output: string;
  timed_out: boolean;
  duration_ms: number;
}

/** 对应 exec.rs 的 append_capped：只保留前 max_bytes 字节，超限部分丢弃。 */
export function append_capped(dst: Buffer, chunk: Buffer, max_bytes: number): Buffer {
  if (dst.length >= max_bytes) {
    return dst;
  }
  const remaining = max_bytes - dst.length;
  if (chunk.length <= remaining) {
    return Buffer.concat([dst, chunk]);
  }
  return Buffer.concat([dst, chunk.subarray(0, remaining)]);
}

/** 对应 exec.rs 的 aggregate_output：把 stdout/stderr 文本合并为一份输出。 */
export function aggregate_output(stdout: string, stderr: string): string {
  if (stderr === "") {
    return stdout;
  }
  if (stdout === "") {
    return stderr;
  }
  return `${stdout}${stdout.endsWith("\n") ? "" : "\n"}${stderr}`;
}

/** 对应 exec.rs 的 finalize_exec_result：汇总退出码、超时、耗时。 */
export function finalize_exec_result(args: {
  exit_code: number;
  stdout: Buffer;
  stderr: Buffer;
  timed_out: boolean;
  duration_ms: number;
}): ExecResult {
  const stdout = args.stdout.toString("utf8");
  const stderr = args.stderr.toString("utf8");
  return {
    exit_code: args.exit_code,
    stdout,
    stderr,
    aggregated_output: aggregate_output(stdout, stderr),
    timed_out: args.timed_out,
    duration_ms: args.duration_ms,
  };
}

/**
 * 对应 exec.rs 的 exec：启动子进程并等待其结束。
 * - 独立的进程组（detached）便于超时时整组终止；
 * - 超时后先 SIGTERM，1s 后仍未退出则 SIGKILL；
 * - stdout/stderr 每块都会触发 on_output，并按上限保留。
 */
export async function exec(params: ExecParams): Promise<ExecResult> {
  if (params.command.length === 0) {
    throw new Error("exec: command is empty");
  }
  const [program, ...args] = params.command;
  const max_bytes = params.max_output_bytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const timeout_ms = params.timeout_ms ?? DEFAULT_TIMEOUT_MS;
  const started = Date.now();

  return await new Promise<ExecResult>((resolve, reject) => {
    let child;
    try {
      child = spawn(program as string, args, {
        cwd: params.cwd,
        env: { ...process.env, ...(params.env ?? {}) },
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (err) {
      reject(err);
      return;
    }

    let stdout: Buffer = Buffer.alloc(0);
    let stderr: Buffer = Buffer.alloc(0);
    let timed_out = false;
    let settled = false;

    const kill_tree = (signal: NodeJS.Signals): void => {
      if (child.pid === undefined) {
        return;
      }
      try {
        if (process.platform !== "win32") {
          process.kill(-child.pid, signal);
        } else {
          child.kill(signal);
        }
      } catch {
        // 进程已退出时忽略 ESRCH。
      }
    };

    const timer = setTimeout(() => {
      timed_out = true;
      kill_tree("SIGTERM");
      setTimeout(() => kill_tree("SIGKILL"), 1_000).unref();
    }, timeout_ms);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < max_bytes) {
        stdout = append_capped(stdout, chunk, max_bytes);
        params.on_output?.("stdout", chunk);
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < max_bytes) {
        stderr = append_capped(stderr, chunk, max_bytes);
        params.on_output?.("stderr", chunk);
      }
    });

    child.on("error", (err) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      const exit_code = code ?? (signal ? -1 : -1);
      resolve(
        finalize_exec_result({
          exit_code,
          stdout,
          stderr,
          timed_out,
          duration_ms: Date.now() - started,
        }),
      );
    });
  });
}
