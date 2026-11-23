import type { ServerResponse } from "node:http";

export interface TranscriptionInput {
  model: string;
  mediaType: string;
  fileName: string;
  bytes: Buffer;
  fields: string[];
}

export interface TranscriptionAnswer {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
  delayMs?: number;
}

export type Transcriber = (input: TranscriptionInput) => TranscriptionAnswer | Promise<TranscriptionAnswer>;

export const defaultTranscriber: Transcriber = (input) => ({
  status: 200,
  body: { text: "Create a payment link for Northwind Bakery.", model: input.model, provider: "redpill", upstreamModel: "openai/whisper-large-v3", usage: { seconds: 3.7, cost: 0.0004 } },
});

/*
 * Answers wisp-proxy's transcription route from the raw multipart body: a
 * request without a valid credential is 401, one without a file 400, and
 * any other is recorded and answered by the transcriber.
 */
export async function answerTranscription(
  request: { url: string; contentType: string; raw: Buffer; authValid: boolean },
  transcriber: Transcriber,
  transcriptions: TranscriptionInput[],
  response: ServerResponse,
): Promise<void> {
  if (!request.authValid) {
    response.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "Unauthorized" }));
    return;
  }
  const form = await new Request(request.url, { method: "POST", headers: { "content-type": request.contentType }, body: new Uint8Array(request.raw) }).formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "file is required", code: "invalid_request" }));
    return;
  }
  const input = { model: String(form.get("model") ?? ""), mediaType: file.type, fileName: file.name, bytes: Buffer.from(await file.arrayBuffer()), fields: [...form.keys()] };
  transcriptions.push(input);
  const answer = await transcriber(input);
  if (answer.delayMs) {
    await new Promise((resolve) => setTimeout(resolve, answer.delayMs));
  }
  response.writeHead(answer.status, { "content-type": "application/json", ...answer.headers }).end(JSON.stringify(answer.body));
}
