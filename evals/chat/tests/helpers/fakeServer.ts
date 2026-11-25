import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown>;
}

export type Handler = (request: RecordedRequest, response: ServerResponse) => void;

export interface FakeServer {
  url: string;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}

export async function startFakeServer(handler: Handler): Promise<FakeServer> {
  const requests: RecordedRequest[] = [];
  const server = createServer((incoming, response) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      let body: Record<string, unknown> = {};
      if (text) {
        body = JSON.parse(text) as Record<string, unknown>;
      }
      const recorded: RecordedRequest = { method: incoming.method ?? "", url: incoming.url ?? "", headers: incoming.headers, body };
      requests.push(recorded);
      handler(recorded, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export function sendSse(response: ServerResponse, events: { event?: string; data: unknown }[]): void {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const entry of events) {
    let frame = "";
    if (entry.event) {
      frame += `event: ${entry.event}\r\n`;
    }
    let data = JSON.stringify(entry.data);
    if (typeof entry.data === "string") {
      data = entry.data;
    }
    frame += `data: ${data}\r\n\r\n`;
    response.write(frame);
  }
  response.end();
}

export function sendJson(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}

export function textCompletion(text: string, model = "fake-model"): { event?: string; data: unknown }[] {
  return [
    { event: "metadata", data: { resolved_provider: "fakeprovider", resolved_model: model, context_length: 128000 } },
    { data: { model: "upstream-id", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] } },
    { data: { model: "upstream-id", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] } },
    { data: { model: "upstream-id", choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 40 } } } },
    { data: "[DONE]" },
  ];
}

export function anthropicMessage(model: string, content: unknown[], stopReason = "end_turn"): Record<string, unknown> {
  return {
    id: "msg_fake",
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 200, output_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 0 },
  };
}
