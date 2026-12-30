// 测试与离线演示用的本地 Mock Responses API 服务器（非原项目代码）。
//
// 它按 OpenAI Responses API 的 SSE 格式返回事件：
//   response.created -> response.output_item.added -> response.output_text.delta...
//   -> response.output_item.done -> response.completed
// 阶段二支持脚本化响应（`script`）：按请求序号依次返回文本或 function_call，
// 用于演示/验证「模型调用工具 -> 执行 -> 回填 -> 再采样」的完整闭环。

import http from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";

/** 脚本中的一次工具调用（对应 Responses API 的 function_call item）。 */
export interface MockToolCall {
  name: string;
  /** JSON 字符串，如 '{"cmd":"ls"}'。 */
  arguments: string;
  call_id?: string;
}

/** 脚本中的一次响应：文本回复、工具调用，或二者兼有。 */
export interface MockResponse {
  text?: string;
  tool_calls?: MockToolCall[];
}

export interface MockServerOptions {
  /** 监听端口；0 表示随机分配空闲端口。 */
  port?: number;
  /** 根据请求体生成回复文本；默认回显最后一条 user 消息。 */
  response_text?: (request: unknown) => string;
  /** 脚本化响应：数组按请求序号取，函数可按请求内容动态决定。 */
  script?: MockResponse[] | ((request: unknown, index: number) => MockResponse | undefined);
}

export interface MockServer {
  /** 形如 http://127.0.0.1:<port> */
  url: string;
  /** 收到的全部请求体，便于测试断言。 */
  requests: unknown[];
  close: () => Promise<void>;
}

type RequestBody = {
  input?: Array<{
    type?: string;
    role?: string;
    content?: Array<{ type?: string; text?: string }>;
    call_id?: string;
    name?: string;
    arguments?: string;
    output?: string;
  }>;
};

function last_user_text(body: RequestBody): string {
  const items = body.input ?? [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item?.type === "message" && item.role === "user") {
      const text = (item.content ?? [])
        .map((content) => (content?.type === "input_text" || content?.type === "output_text" ? content.text ?? "" : ""))
        .join("");
      if (text !== "") {
        return text;
      }
    }
  }
  return "";
}

function default_response_text(body: RequestBody): string {
  const user_text = last_user_text(body);
  return `Mock reply to: ${user_text}`;
}

function split_chunks(text: string, size: number): string[] {
  const chars = Array.from(text);
  const chunks: string[] = [];
  for (let i = 0; i < chars.length; i += size) {
    chunks.push(chars.slice(i, i + size).join(""));
  }
  return chunks.length > 0 ? chunks : [""];
}

export function start_mock_server(options: MockServerOptions = {}): Promise<MockServer> {
  const requests: unknown[] = [];

  const server = http.createServer((req, res) => {
    void (async () => {
      if (req.method !== "POST" || !req.url?.endsWith("/responses")) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "not found" } }));
        return;
      }

      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.from(chunk as Uint8Array));
      }
      let body: RequestBody;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as RequestBody;
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "invalid json" } }));
        return;
      }
      requests.push(body);
      const request_index = requests.length - 1;

      // 取脚本响应（数组按序号，函数按内容）；没有脚本时走默认文本回复。
      let scripted: MockResponse | undefined;
      if (typeof options.script === "function") {
        scripted = options.script(body, request_index);
      } else if (Array.isArray(options.script)) {
        scripted = options.script[request_index];
      }
      const tool_calls = scripted?.tool_calls ?? [];
      const text =
        scripted?.text ??
        (tool_calls.length > 0
          ? ""
          : options.response_text
            ? options.response_text(body)
            : default_response_text(body));

      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });

      const send = (event: string, data: unknown): void => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      const response_id = `resp_mock_${requests.length}`;
      const message_id = `msg_mock_${requests.length}`;

      const message_item =
        text !== ""
          ? {
              id: message_id,
              type: "message",
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text, annotations: [] }],
            }
          : null;

      const function_items = tool_calls.map((call, i) => ({
        id: `fc_mock_${requests.length}_${i}`,
        type: "function_call",
        name: call.name,
        arguments: call.arguments,
        call_id: call.call_id ?? `call_mock_${requests.length}_${i}`,
        status: "completed",
      }));

      send("response.created", {
        type: "response.created",
        response: { id: response_id, status: "in_progress" },
      });

      // 1) 文本消息项（先 added，再 delta，最后 done）
      if (message_item) {
        send("response.output_item.added", {
          type: "response.output_item.added",
          output_index: 0,
          item: { id: message_id, type: "message", role: "assistant", content: [] },
        });
        for (const delta of split_chunks(text, 4)) {
          send("response.output_text.delta", {
            type: "response.output_text.delta",
            item_id: message_id,
            output_index: 0,
            content_index: 0,
            delta,
          });
        }
        send("response.output_item.done", {
          type: "response.output_item.done",
          output_index: 0,
          item: message_item,
        });
      }

      // 2) function_call 项（added -> done）
      function_items.forEach((item, i) => {
        const output_index = (message_item ? 1 : 0) + i;
        send("response.output_item.added", {
          type: "response.output_item.added",
          output_index,
          item: { ...item, status: "in_progress" },
        });
        send("response.output_item.done", {
          type: "response.output_item.done",
          output_index,
          item,
        });
      });

      const output = [...(message_item ? [message_item] : []), ...function_items];

      send("response.completed", {
        type: "response.completed",
        response: {
          id: response_id,
          status: "completed",
          output,
          usage: {
            input_tokens: 12,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens: 8,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens: 20,
          },
        },
      });
      res.end();
    })();
  });

  return new Promise<MockServer>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        requests,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

// 允许直接运行：`tsx scripts/mock-responses-server.ts` 会监听 8787 端口并打印 URL。
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const server = await start_mock_server({ port: Number(process.env.PORT ?? 8787) });
  console.log(`mock Responses API listening at ${server.url}/v1`);
}
