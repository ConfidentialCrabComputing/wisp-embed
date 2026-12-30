import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { chunkBytes, realtimeChunkPath, realtimeDictationPath, realtimeEventsPath, realtimeStopPath } from "@usewisp/embed-protocol/realtimeDictation";
import { readSSE } from "@usewisp/embed-protocol/sse";
import { createMemoryKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { installFakeMicrophone } from "../../../sdk/tests/helpers/fakeMicrophone.js";
import type { FakeMicrophone } from "../../../sdk/tests/helpers/fakeMicrophone.js";
import { call, createTestAssistant, publicDocument, testDocument } from "../helpers/api.js";
import { webm } from "../helpers/clips.js";
import type { TranscriptionAnswer } from "../helpers/fakeTranscription.js";
import { mintSessionToken, serviceFetch } from "../helpers/sealed.js";
import { databaseURL, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const webmClip = new Uint8Array(readFileSync(new URL("../../../../evals/dictation/data/clips/en-1-sarah.webm", import.meta.url)));
const threeSeconds = webm({ declared: 3_000, clusters: [{ timecode: 0, blocks: [{ relative: 0 }, { relative: 2_900 }] }] });
const ok = (seconds = 3.7): TranscriptionAnswer => ({ status: 200, body: { text: "Hello there", model: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3", usage: { seconds, cost: 0 } } });
let stack: Stack;
let database: pg.Pool;
let microphone: FakeMicrophone | undefined;

beforeAll(() => {
  database = new pg.Pool({ connectionString: databaseURL, max: 2 });
});

afterAll(async () => {
  await database.end();
});

afterEach(async () => {
  microphone?.uninstall();
  microphone = undefined;
  await stack.close();
});

async function stackWith(document: Record<string, unknown>): Promise<void> {
  stack = await startStack({ transcription: { modelID: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3", timeoutMs: 2_000 } });
  expect((await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument(document) })).status).toBe(200);
}

function limited(dictationSecondsPerDay: number, realtimeDictation = false): Record<string, unknown> {
  return { dictation: true, realtimeDictation, limits: { ...(testDocument().limits as object), dictationSecondsPerDay } };
}

async function tokenFor(endUserID: string): Promise<string> {
  return (await mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID: stack.assistant.assistantID, endUserID, promptVariables: { plan: "pro" } })).token;
}

async function post(bytes: Uint8Array, token: string, replaces?: string): Promise<{ status: number; body: Record<string, unknown>; retryAfter: string | null }> {
  let path = `${stack.service.url}/v1/assistants/${stack.assistant.assistantID}/dictations`;
  if (replaces) {
    path += `?replaces=${replaces}`;
  }
  const response = await serviceFetch(path, { method: "POST", headers: { "content-type": "audio/webm", authorization: `Bearer ${token}` }, body: new Uint8Array(bytes) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown>, retryAfter: response.headers.get("retry-after") };
}

function send(path: string, method: string, token: string, body?: Uint8Array<ArrayBuffer> | string, contentType = "application/json"): Promise<Response> {
  return serviceFetch(`${stack.service.url}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": contentType }, body });
}

async function used(): Promise<number[]> {
  const { rows } = await database.query<{ seconds: number }>("SELECT seconds FROM dictation_usage WHERE assistant_id = $1 ORDER BY seconds", [stack.assistant.assistantID]);
  return rows.map((row) => row.seconds);
}

function nextMidnight(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
}

describe("the daily allowance of dictation seconds", () => {
  it("names the allowance in the capabilities, holds a clip's read seconds, keeps the billed ones, frees a busy, refused or invalid clip's and keeps an unknown one's", { timeout: 60_000 }, async () => {
    await stackWith(limited(200));
    expect(await stack.client.capabilities()).toMatchObject({ dictation: true, maxDictationSecondsPerDay: 200 });
    const token = await tokenFor("ada");
    stack.fake.set({ transcriber: () => ok(3.7) });
    expect(await post(threeSeconds, token)).toMatchObject({ status: 200 });
    expect(await used()).toEqual([4]);
    stack.fake.set({ transcriber: () => ({ status: 429, body: { code: "busy" }, headers: { "retry-after": "3" } }) });
    expect(await post(threeSeconds, token)).toMatchObject({ status: 503, body: { error: "busy" } });
    expect(await used()).toEqual([0, 4]);
    stack.fake.set({ transcriber: () => ({ status: 403, body: { error: "quota_exceeded" } }) });
    expect(await post(threeSeconds, token)).toMatchObject({ status: 502, body: { error: "dictationUnavailable" } });
    expect(await used()).toEqual([0, 0, 4]);
    stack.fake.set({ transcriber: () => ({ status: 400, body: { code: "unsupported_audio" } }) });
    expect(await post(threeSeconds, token)).toMatchObject({ status: 400, body: { error: "invalidClip" } });
    expect(await used()).toEqual([0, 0, 0, 4]);
    stack.fake.set({ transcriber: () => ({ status: 200, body: { unreadable: true } }) });
    expect(await post(threeSeconds, token)).toMatchObject({ status: 502, body: { error: "dictationUnavailable" } });
    expect(await used()).toEqual([0, 0, 0, 4, 4]);
    const { rows } = await database.query<{ seconds: string }>("SELECT sum(seconds)::text AS seconds FROM usage_records WHERE assistant_id = $1 AND kind = 'dictation'", [stack.assistant.assistantID]);
    expect(rows[0]?.seconds).toBe("3.700");
  });

  it("refuses a clip past what is left with the next UTC midnight, a clip longer than the allowance at once, and takes the last seconds", { timeout: 60_000 }, async () => {
    await stackWith(limited(6));
    const token = await tokenFor("ada");
    expect(await post(webm({ declared: 7_000, clusters: [{ timecode: 0, blocks: [{ relative: 0 }, { relative: 6_900 }] }] }), token)).toMatchObject({ status: 409, body: { error: "dictationExceedsAssistantBudget" } });
    stack.fake.set({ transcriber: () => ok(3.2) });
    expect(await post(threeSeconds, token)).toMatchObject({ status: 200 });
    const refused = await post(threeSeconds, token);
    expect(refused).toMatchObject({ status: 429, body: { error: "dictationBudgetExhausted", retryAt: nextMidnight() } });
    expect(Number(refused.retryAfter)).toBeGreaterThan(0);
    expect(stack.fake.transcriptions).toHaveLength(1);
    const short = webm({ declared: 1_500, clusters: [{ timecode: 0, blocks: [{ relative: 0 }, { relative: 1_400 }] }] });
    stack.fake.set({ transcriber: () => ok(1.4) });
    expect(await post(short, token)).toMatchObject({ status: 200 });
    expect(await used()).toEqual([2, 4]);
  });

  it("takes nothing for a clip refused because the End User is already dictating", { timeout: 60_000 }, async () => {
    await stackWith(limited(200));
    const token = await tokenFor("ada");
    stack.fake.set({ transcriber: () => ({ ...ok(), delayMs: 800 }) });
    const first = post(threeSeconds, token);
    await waitFor(() => stack.fake.transcriptions.length === 1);
    expect(await post(threeSeconds, token)).toMatchObject({ status: 409, body: { error: "dictationInProgress" } });
    expect((await first).status).toBe(200);
    expect(await used()).toEqual([4]);
  });

  it("forwards only the granted realtime audio, gives the limit with its reset, commits on its own, and refuses the next start", { timeout: 60_000 }, async () => {
    await stackWith(limited(1, true));
    const token = await tokenFor("ada");
    const dictationID = randomUUID();
    const started = await send(realtimeDictationPath(stack.assistant.assistantID, dictationID), "PUT", token, JSON.stringify({ language: "fr", roomBytes: 16_384 }));
    const { acceptanceID } = (await started.json()) as { acceptanceID: string };
    for (let index = 0; index < 8; index += 1) {
      const status = (await send(realtimeChunkPath(stack.assistant.assistantID, dictationID, acceptanceID, index), "PUT", token, new Uint8Array(chunkBytes), "application/octet-stream")).status;
      if (index < 5) {
        expect(status).toBe(204);
      } else {
        expect([204, 409]).toContain(status);
      }
    }
    const answer = await send(realtimeEventsPath(stack.assistant.assistantID, dictationID, acceptanceID, 0), "GET", token);
    const seen: unknown[] = [];
    for await (const event of readSSE(answer.body as ReadableStream<Uint8Array>)) {
      seen.push(JSON.parse(event.data));
    }
    expect(seen.filter((event) => (event as { type: string }).type !== "partial")).toEqual([
      { type: "limit", eventID: expect.any(Number), retryAt: nextMidnight() },
      { type: "commit", eventID: expect.any(Number) },
      { type: "final", eventID: expect.any(Number), text: "mot ", confirmed: false },
    ]);
    expect(stack.fake.realtime.calls[0]?.bytes).toBe(5 * chunkBytes);
    expect((await send(realtimeStopPath(stack.assistant.assistantID, dictationID, acceptanceID), "PUT", token, JSON.stringify({ lastIndex: 9 }))).status).toBe(409);
    await waitFor(async () => (await used()).join() === "1");
    const next = await send(realtimeDictationPath(stack.assistant.assistantID, randomUUID()), "PUT", token, JSON.stringify({ language: "fr", roomBytes: 16_384 }));
    expect(next.status).toBe(429);
    expect(await next.json()).toEqual({ error: "dictationBudgetExhausted", retryAt: nextMidnight() });
    expect(Number(next.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("gives back the held seconds a realtime dictation did not forward, and lets another End User's clip not end it", { timeout: 60_000 }, async () => {
    await stackWith(limited(100, true));
    const token = await tokenFor("ada");
    const dictationID = randomUUID();
    const started = await send(realtimeDictationPath(stack.assistant.assistantID, dictationID), "PUT", token, JSON.stringify({ language: "fr", roomBytes: 16_384 }));
    const { acceptanceID } = (await started.json()) as { acceptanceID: string };
    for (let index = 0; index < 8; index += 1) {
      await send(realtimeChunkPath(stack.assistant.assistantID, dictationID, acceptanceID, index), "PUT", token, new Uint8Array(chunkBytes), "application/octet-stream");
    }
    stack.fake.set({ transcriber: () => ok(3.2) });
    expect(await post(threeSeconds, await tokenFor("grace"), dictationID)).toMatchObject({ status: 200 });
    expect((await send(realtimeChunkPath(stack.assistant.assistantID, dictationID, acceptanceID, 8), "PUT", token, new Uint8Array(chunkBytes), "application/octet-stream")).status).toBe(204);
    expect((await send(realtimeStopPath(stack.assistant.assistantID, dictationID, acceptanceID), "PUT", token, JSON.stringify({ lastIndex: 8 }))).status).toBe(204);
    await waitFor(async () => (await used()).join() === "2,4");
  });

  it("dictates in realtime from the SDK on an Assistant without a backend, its Browser Key proven on every request", { timeout: 60_000 }, async () => {
    stack = await startStack();
    const limits = { ...(publicDocument().limits as object), dictationSecondsPerDay: 60 };
    const { assistantID } = await createTestAssistant(stack.service.url, stack.key, publicDocument({ name: "public dictation", dictation: true, realtimeDictation: true, limits }));
    const client = createAssistantClient({ serviceURL: stack.service.url, assistantID, verification: "off", browserKeyStore: createMemoryKeyStore() });
    try {
      expect(await client.capabilities()).toMatchObject({ dictation: true, realtimeDictation: true, maxDictationSecondsPerDay: 60 });
      microphone = installFakeMicrophone({ bytes: webmClip });
      await client.dictation.start({ language: "fr-FR", roomBytes: 8_000 });
      await waitFor(() => client.dictation.getSnapshot().partialText === "");
      microphone.emit(16_000 * 2 + 1_000);
      await waitFor(() => client.dictation.getSnapshot().partialText === "mot mot ");
      client.dictation.stop();
      await waitFor(() => client.dictation.getSnapshot().state === "idle");
      expect(client.dictation.getSnapshot().result).toEqual({ kind: "text", text: "mot mot ", confirmed: true });
      await waitFor(async () => (await database.query<{ seconds: number }>("SELECT seconds FROM dictation_usage WHERE assistant_id = $1", [assistantID])).rows[0]?.seconds === 3);
    } finally {
      client.close();
    }
  });
});
