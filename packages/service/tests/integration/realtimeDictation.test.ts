import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { chunkBytes, realtimeChunkPath, realtimeDictationPath, realtimeEventsPath, realtimeStopPath } from "@usewisp/embed-protocol/realtimeDictation";
import { readSSE } from "@usewisp/embed-protocol/sse";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installFakeMicrophone } from "../../../sdk/tests/helpers/fakeMicrophone.js";
import type { FakeMicrophone } from "../../../sdk/tests/helpers/fakeMicrophone.js";
import { call, testDocument } from "../helpers/api.js";
import { mintSessionToken, serviceFetch } from "../helpers/sealed.js";
import { databaseURL, linkClerkOrganization, startStack, unlinkClerkOrganization, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const webmClip = new Uint8Array(readFileSync(new URL("../../../../evals/dictation/data/clips/en-1-sarah.webm", import.meta.url)));
let stack: Stack;
let database: pg.Pool;
let token: string;
let microphone: FakeMicrophone | undefined;

beforeAll(() => {
  database = new pg.Pool({ connectionString: databaseURL, max: 2 });
});

afterAll(async () => {
  await database.end();
});

afterEach(async () => {
  vi.restoreAllMocks();
  microphone?.uninstall();
  microphone = undefined;
  await stack.close();
});

async function stackWith(document: Record<string, unknown>): Promise<void> {
  stack = await startStack();
  expect((await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument(document) })).status).toBe(200);
  token = await stack.token();
}

function send(path: string, method: string, body?: Uint8Array<ArrayBuffer> | string, bearer = token, contentType = "application/json"): Promise<Response> {
  return serviceFetch(`${stack.service.url}${path}`, { method, headers: { authorization: `Bearer ${bearer}`, "content-type": contentType }, body });
}

function start(dictationID: string, language = "fr-FR", roomBytes = 16_384, bearer = token): Promise<Response> {
  return send(realtimeDictationPath(stack.assistant.assistantID, dictationID), "PUT", JSON.stringify({ language, roomBytes }), bearer);
}

async function accept(dictationID: string): Promise<string> {
  const answer = await start(dictationID);
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { acceptanceID: string }).acceptanceID;
}

function chunk(dictationID: string, acceptanceID: string, index: number, bearer = token): Promise<Response> {
  return send(realtimeChunkPath(stack.assistant.assistantID, dictationID, acceptanceID, index), "PUT", new Uint8Array(chunkBytes), bearer, "application/octet-stream");
}

function chunkFrom(origin: string, dictationID: string, acceptanceID: string, index: number): Promise<Response> {
  const path = realtimeChunkPath(stack.assistant.assistantID, dictationID, acceptanceID, index);
  return serviceFetch(`${stack.service.url}${path}`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream", origin }, body: new Uint8Array(chunkBytes) });
}

function replaceDocument(document: Record<string, unknown>): Promise<{ status: number }> {
  return call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument(document) });
}

async function events(dictationID: string, acceptanceID: string, after = 0): Promise<unknown[]> {
  const answer = await send(realtimeEventsPath(stack.assistant.assistantID, dictationID, acceptanceID, after), "GET");
  expect(answer.status).toBe(200);
  const seen: unknown[] = [];
  for await (const event of readSSE(answer.body as ReadableStream<Uint8Array>)) {
    seen.push(JSON.parse(event.data));
  }
  return seen;
}

async function errorOf(answer: Promise<Response>): Promise<[number, string]> {
  const response = await answer;
  return [response.status, ((await response.json()) as { error: string }).error];
}

describe("realtime dictation through the encrypted channel", () => {
  it("names realtime and its languages in the capabilities only when it is on", { timeout: 60_000 }, async () => {
    await stackWith({ dictation: true, realtimeDictation: true });
    expect(await stack.client.capabilities()).toMatchObject({ dictation: true, realtimeDictation: true, realtimeLanguages: ["en", "ru", "de", "fr", "es", "ja"] });
    expect((await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ dictation: true }) })).status).toBe(200);
    const capabilities = await (await send(`/v1/assistants/${stack.assistant.assistantID}/capabilities`, "GET")).json();
    expect(capabilities).not.toHaveProperty("realtimeDictation");
  });

  it("streams the audio to wisp-proxy as it comes, commits on the stop, gives the final text, and bills the forwarded seconds", { timeout: 60_000 }, async () => {
    await stackWith({ dictation: true, realtimeDictation: true });
    const dictationID = randomUUID();
    const acceptanceID = await accept(dictationID);
    expect(((await (await start(dictationID)).json()) as { acceptanceID: string }).acceptanceID).toBe(acceptanceID);
    for (let index = 0; index < 9; index += 1) {
      expect((await chunk(dictationID, acceptanceID, index)).status).toBe(204);
    }
    expect((await chunk(dictationID, acceptanceID, 3)).status).toBe(204);
    const [proxied] = stack.fake.realtime.calls;
    await waitFor(() => proxied?.bytes === 9 * chunkBytes);
    expect(proxied).toMatchObject({ url: "/v1/audio/transcriptions/realtime?model=voxtral-mini-4b-realtime", ended: false });
    expect(proxied?.headers["content-type"]).toBe("application/octet-stream");
    expect(stack.fake.realtime.calls).toHaveLength(1);
    const stop = send(realtimeStopPath(stack.assistant.assistantID, dictationID, acceptanceID), "PUT", JSON.stringify({ lastIndex: 8 }));
    expect((await stop).status).toBe(204);
    expect(await events(dictationID, acceptanceID)).toEqual([
      { type: "commit", eventID: 2 },
      { type: "final", eventID: 3, text: "mot ", confirmed: true },
    ]);
    const { rows } = await database.query<{ seconds: string; model_id: string }>("SELECT seconds::text, model_id FROM usage_records WHERE assistant_id = $1 AND kind = 'dictation'", [stack.assistant.assistantID]);
    await waitFor(async () => (await database.query<{ seconds: string }>("SELECT seconds::text FROM usage_records WHERE assistant_id = $1 AND kind = 'dictation'", [stack.assistant.assistantID])).rows[0]?.seconds === "1.800");
    expect(rows.map((row) => row.model_id)).toEqual(["voxtral-mini-4b-realtime"]);
    expect(await events(dictationID, acceptanceID, 3)).toEqual([]);
    expect(await errorOf(send(realtimeEventsPath(stack.assistant.assistantID, dictationID, acceptanceID, 3), "GET"))).toEqual([410, "dictationExpired"]);
    expect((await send(realtimeDictationPath(stack.assistant.assistantID, dictationID), "DELETE")).status).toBe(204);
    expect(await errorOf(send(realtimeEventsPath(stack.assistant.assistantID, dictationID, acceptanceID, 3), "GET"))).toEqual([410, "dictationExpired"]);
    expect(await errorOf(start(dictationID))).toEqual([409, "dictationEnded"]);
  });

  it("refuses a start in an unmeasured language, with too little room, with realtime off, or while another dictation of the End User is live", { timeout: 60_000 }, async () => {
    await stackWith({ dictation: true, realtimeDictation: true });
    expect(await errorOf(start(randomUUID(), "pl-PL"))).toEqual([400, "languageNotRealtime"]);
    expect(await errorOf(start("not-a-uuid"))).toEqual([400, "invalidRequest"]);
    expect((await start(randomUUID(), "fr", 1_000)).status).toBe(400);
    const first = randomUUID();
    await accept(first);
    expect(await errorOf(start(randomUUID()))).toEqual([409, "dictationInProgress"]);
    const clip = send(`/v1/assistants/${stack.assistant.assistantID}/dictations`, "POST", webmClip, token, "audio/webm");
    expect(await errorOf(clip)).toEqual([409, "dictationInProgress"]);
    expect((await send(realtimeDictationPath(stack.assistant.assistantID, first), "DELETE")).status).toBe(204);
    expect((await start(randomUUID())).status).toBe(200);
    expect((await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ dictation: true }) })).status).toBe(200);
    expect(await errorOf(start(randomUUID()))).toEqual([403, "realtimeOff"]);
  });

  it("refuses a start of an Organization whose Console link does not verify with 403 organizationNotLinked, opening no socket", { timeout: 60_000 }, async () => {
    await stackWith({ dictation: true, realtimeDictation: true });
    await unlinkClerkOrganization(stack.organization.organizationID);
    expect(await errorOf(start(randomUUID()))).toEqual([403, "organizationNotLinked"]);
    expect(stack.fake.realtime.calls).toEqual([]);
    await linkClerkOrganization(stack.organization.organizationID);
    expect((await start(randomUUID())).status).toBe(200);
  });

  it("refuses a start with 503 organizationUnavailable when the Clerk organization lookup fails on every attempt, opening no socket", { timeout: 60_000 }, async () => {
    await stackWith({ dictation: true, realtimeDictation: true });
    const query = pg.Pool.prototype.query;
    let lookups = 0;
    vi.spyOn(pg.Pool.prototype, "query").mockImplementation(function (this: pg.Pool, ...args: Parameters<pg.Pool["query"]>) {
      if (typeof args[0] === "string" && args[0].startsWith("SELECT clerk_organization_id")) {
        lookups += 1;
        return Promise.reject(new Error("database down"));
      }
      return Reflect.apply(query, this, args);
    } as pg.Pool["query"]);
    expect(await errorOf(start(randomUUID()))).toEqual([503, "organizationUnavailable"]);
    expect(lookups).toBe(3);
    expect(stack.fake.realtime.calls).toEqual([]);
  });

  it("answers a repeated start of an accepted dictation with its acceptance, even when the link lookup would fail", { timeout: 60_000 }, async () => {
    await stackWith({ dictation: true, realtimeDictation: true });
    const dictationID = randomUUID();
    const acceptanceID = await accept(dictationID);
    const query = pg.Pool.prototype.query;
    vi.spyOn(pg.Pool.prototype, "query").mockImplementation(function (this: pg.Pool, ...args: Parameters<pg.Pool["query"]>) {
      if (typeof args[0] === "string" && args[0].startsWith("SELECT clerk_organization_id")) {
        return Promise.reject(new Error("database down"));
      }
      return Reflect.apply(query, this, args);
    } as pg.Pool["query"]);
    const repeated = await start(dictationID);
    expect([repeated.status, await repeated.json()]).toEqual([200, { acceptanceID }]);
  });

  it("frees the End User's place when wisp-proxy refuses the start, and a clip naming an abandoned ID ends it and marks it", { timeout: 60_000 }, async () => {
    await stackWith({ dictation: true, realtimeDictation: true });
    stack.fake.realtime.script = { ...stack.fake.realtime.script, refusal: { status: 503, code: "unverified" } };
    expect(await errorOf(start(randomUUID()))).toEqual([502, "dictationUnavailable"]);
    stack.fake.realtime.script = { ...stack.fake.realtime.script, refusal: undefined };
    const abandoned = randomUUID();
    await accept(abandoned);
    const replacing = `/v1/assistants/${stack.assistant.assistantID}/dictations?replaces=${abandoned}`;
    expect(await (await send(replacing, "POST", new Uint8Array(10), token, "audio/webm")).json()).toEqual({ error: "invalidClip" });
    expect((await start(abandoned)).status).toBe(200);
    expect(await (await send(replacing, "POST", webmClip, token, "audio/webm")).json()).toMatchObject({ text: expect.any(String) });
    await waitFor(() => stack.fake.realtime.calls.at(-1)?.closed === true);
    expect(await errorOf(start(abandoned))).toEqual([409, "dictationEnded"]);
    expect((await start(randomUUID())).status).toBe(200);
  });

  it("charges a DELETE of an unseen ID to the End User's starts, and says when to try again", { timeout: 60_000 }, async () => {
    await stackWith({ dictation: true, realtimeDictation: true });
    for (let count = 0; count < 6; count += 1) {
      expect((await send(realtimeDictationPath(stack.assistant.assistantID, randomUUID()), "DELETE")).status).toBe(204);
    }
    const refused = await send(realtimeDictationPath(stack.assistant.assistantID, randomUUID()), "DELETE");
    expect([refused.status, refused.headers.get("retry-after"), ((await refused.json()) as { error: string }).error]).toEqual([429, "10", "tooManyStarts"]);
  });

  it("applies new allowed origins to a live dictation, and ends it once its Assistant no longer allows it or is deleted", { timeout: 60_000 }, async () => {
    await stackWith({ dictation: true, realtimeDictation: true });
    const dictationID = randomUUID();
    const acceptanceID = await accept(dictationID);
    expect((await chunkFrom("https://app.example.com", dictationID, acceptanceID, 0)).status).toBe(204);
    expect((await replaceDocument({ dictation: true, realtimeDictation: true, allowedOrigins: ["https://other.example.com"] })).status).toBe(200);
    expect(await errorOf(chunkFrom("https://app.example.com", dictationID, acceptanceID, 1))).toEqual([403, "originNotAllowed"]);
    expect((await chunkFrom("https://other.example.com", dictationID, acceptanceID, 1)).status).toBe(204);
    expect((await replaceDocument({ dictation: true, allowedOrigins: ["https://other.example.com"] })).status).toBe(200);
    expect(await events(dictationID, acceptanceID)).toEqual([{ type: "failed", eventID: 1, reason: "assistantChanged" }]);
    expect((await replaceDocument({ dictation: true, realtimeDictation: true })).status).toBe(200);
    const next = randomUUID();
    const nextAcceptance = await accept(next);
    expect((await call(stack.service.url, "DELETE", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key })).status).toBe(204);
    await waitFor(() => stack.fake.realtime.calls.at(-1)?.closed === true);
    expect(await errorOf(send(realtimeEventsPath(stack.assistant.assistantID, dictationID, acceptanceID, 0), "GET"))).toEqual([410, "dictationExpired"]);
    expect(await errorOf(send(realtimeEventsPath(stack.assistant.assistantID, next, nextAcceptance, 0), "GET"))).toEqual([410, "dictationExpired"]);
  });

  it("admits the chunks of a dictation only for its End User and its current acceptance", { timeout: 60_000 }, async () => {
    await stackWith({ dictation: true, realtimeDictation: true });
    const dictationID = randomUUID();
    const acceptanceID = await accept(dictationID);
    const other = await mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID: stack.assistant.assistantID, endUserID: "someone-else" });
    expect(await errorOf(chunk(dictationID, acceptanceID, 0, other.token))).toEqual([404, "dictationNotFound"]);
    expect(await errorOf(chunk(dictationID, randomUUID(), 0))).toEqual([409, "acceptanceMismatch"]);
    expect(await errorOf(chunk(dictationID, acceptanceID, 0, "not-a-token"))).toEqual([401, "unauthenticated"]);
    const hexIndex = realtimeChunkPath(stack.assistant.assistantID, dictationID, acceptanceID, 0).replace(/\/0$/, "/0x1");
    expect(await errorOf(send(hexIndex, "PUT", new Uint8Array(chunkBytes), token, "application/octet-stream"))).toEqual([400, "invalidChunk"]);
    const odd = send(realtimeChunkPath(stack.assistant.assistantID, dictationID, acceptanceID, 0), "PUT", new Uint8Array(100), token, "application/octet-stream");
    expect(await errorOf(odd)).toEqual([400, "invalidChunk"]);
    expect(await events(dictationID, acceptanceID)).toEqual([{ type: "failed", eventID: 1, reason: "invalidChunk" }]);
  });

  it("dictates in realtime from the SDK: partial text while capturing, then the final text once every chunk is in", { timeout: 60_000 }, async () => {
    await stackWith({ dictation: true, realtimeDictation: true });
    microphone = installFakeMicrophone({ bytes: webmClip });
    const dictation = stack.client.dictation;
    await dictation.start({ language: "fr-FR", roomBytes: 8_000 });
    await waitFor(() => dictation.getSnapshot().partialText === "");
    microphone.emit(16_000 * 2 + 1_000);
    await waitFor(() => dictation.getSnapshot().partialText === "mot mot ");
    expect(dictation.getSnapshot().state).toBe("recording");
    dictation.stop();
    await waitFor(() => dictation.getSnapshot().state === "idle");
    expect(dictation.getSnapshot().result).toEqual({ kind: "text", text: "mot mot ", confirmed: true });
    const [proxied] = stack.fake.realtime.calls;
    expect(proxied?.bytes).toBe(11 * chunkBytes);
    await waitFor(async () => (await database.query<{ seconds: string }>("SELECT seconds::text FROM usage_records WHERE assistant_id = $1 AND kind = 'dictation'", [stack.assistant.assistantID])).rows[0]?.seconds === "2.200");
  });

  it("goes on as a clip from the SDK, naming the abandoned ID, when wisp-proxy refuses the realtime start", { timeout: 60_000 }, async () => {
    await stackWith({ dictation: true, realtimeDictation: true });
    stack.fake.realtime.script = { ...stack.fake.realtime.script, refusal: { status: 503, code: "unverified" } };
    microphone = installFakeMicrophone({ bytes: webmClip });
    const dictation = stack.client.dictation;
    await dictation.start({ language: "en", roomBytes: 8_000 });
    await waitFor(() => stack.fake.realtime.calls.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(dictation.getSnapshot()).toMatchObject({ state: "recording" });
    dictation.stop();
    await waitFor(() => dictation.getSnapshot().state === "idle");
    expect(dictation.getSnapshot().result).toMatchObject({ kind: "text", text: expect.stringMatching(/\w/), confirmed: true });
    expect(dictation.getSnapshot().partialText).toBeUndefined();
  });
});
