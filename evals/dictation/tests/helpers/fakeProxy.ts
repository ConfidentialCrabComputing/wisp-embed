import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

export interface ProxyRequest {
  headers: IncomingHttpHeaders;
  path: string;
  model: string;
  fileName: string;
  audioHash: string;
}

export interface ProxyReply {
  status: number;
  body: string;
  headers?: Record<string, string>;
  delayMs?: number;
}

export interface FakeProxy {
  baseURL: string;
  requests: ProxyRequest[];
  close: () => Promise<void>;
}

export function audioHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const upstreamModels = new Map([
  ["whisper-large-v3", "openai/whisper-large-v3"],
  ["voxtral-test", "mistralai/voxtral-small-24b-2507"],
]);

export function transcript(text: string, model: string, seconds = 3): ProxyReply {
  const upstreamModel = upstreamModels.get(model) ?? model;
  return { status: 200, body: JSON.stringify({ text, model, provider: "redpill", upstreamModel, usage: { seconds, cost: seconds * 0.0001 } }) };
}

export async function startFakeProxy(reply: (request: ProxyRequest, count: number) => ProxyReply): Promise<FakeProxy> {
  const requests: ProxyRequest[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.from(chunk));
    }
    const form = await new Request("http://fake.test", { method: "POST", headers: { "content-type": req.headers["content-type"] ?? "" }, body: Buffer.concat(chunks) }).formData();
    const file = form.get("file");
    let fileName = "";
    let bytes = new Uint8Array();
    if (file instanceof File) {
      fileName = file.name;
      bytes = new Uint8Array(await file.arrayBuffer());
    }
    const request: ProxyRequest = { headers: req.headers, path: req.url ?? "", model: String(form.get("model")), fileName, audioHash: audioHash(bytes) };
    requests.push(request);
    let answer: ProxyReply = { status: 400, body: JSON.stringify({ error: "model must name a transcription model.", code: "invalid_request" }) };
    if (upstreamModels.has(request.model)) {
      answer = reply(request, requests.length);
    }
    if (answer.delayMs) {
      await new Promise((resolve) => setTimeout(resolve, answer.delayMs));
    }
    if (res.destroyed) {
      return;
    }
    res.writeHead(answer.status, { "content-type": "application/json", ...answer.headers });
    res.end(answer.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseURL: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
