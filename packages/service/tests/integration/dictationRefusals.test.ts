import { readFileSync } from "node:fs";
import { maxClipBytes } from "@usewisp/embed-protocol/dictation";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { call, createTestAssistant, createTestOrganization, newClerkOrganizationID, testDocument } from "../helpers/api.js";
import { webm } from "../helpers/clips.js";
import type { TranscriptionAnswer } from "../helpers/fakeTranscription.js";
import { mintSessionToken, serviceFetch } from "../helpers/sealed.js";
import { databaseURL, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const clip = new Uint8Array(readFileSync(new URL("../../../../evals/dictation/data/clips/en-1-sarah.webm", import.meta.url)));
const ok = (seconds = 3.7): TranscriptionAnswer => ({ status: 200, body: { text: "Hello there", model: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3", usage: { seconds, cost: 0 } } });
let stack: Stack;
let database: pg.Pool;

beforeAll(() => {
  database = new pg.Pool({ connectionString: databaseURL, max: 2 });
});

afterAll(async () => {
  await database.end();
});

afterEach(async () => {
  await stack.close();
});

async function dictationStack(transcriptionTimeoutMs = 5_000): Promise<Stack> {
  const started = await startStack({ transcription: { modelID: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3", timeoutMs: transcriptionTimeoutMs } });
  await call(started.service.url, "PUT", `/v1/assistants/${started.assistant.assistantID}`, { key: started.key, body: testDocument({ dictation: true }) });
  return started;
}

async function tokenFor(assistantID: string, endUserID: string): Promise<string> {
  return (await mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID, endUserID, promptVariables: { plan: "pro" } })).token;
}

async function post(bytes: Uint8Array, options: { contentType?: string; token?: string; assistantID?: string } = {}): Promise<{ status: number; body: unknown; retryAfter: string | null }> {
  const assistantID = options.assistantID ?? stack.assistant.assistantID;
  const token = options.token ?? (await stack.token());
  const response = await serviceFetch(`${stack.service.url}/v1/assistants/${assistantID}/dictations`, {
    method: "POST",
    headers: { "content-type": options.contentType ?? "audio/webm", authorization: `Bearer ${token}` },
    body: new Uint8Array(bytes),
  });
  return { status: response.status, body: await response.json(), retryAfter: response.headers.get("retry-after") };
}

describe("dictation refusals in the service", () => {
  it("refuses a clip over two minutes, over 4 MiB, of another type or unreadable before calling the proxy, and withholds the text of one billed over two minutes", { timeout: 60_000 }, async () => {
    stack = await dictationStack();
    const long = webm({ declared: 3_000, clusters: [{ timecode: 121_000, blocks: [{ relative: 0 }] }] });
    expect(await post(long)).toMatchObject({ status: 413, body: { error: "clipTooLong" } });
    expect(await post(new Uint8Array(maxClipBytes + 1))).toMatchObject({ status: 413, body: { error: "clipTooLong" } });
    expect(await post(clip, { contentType: "audio/ogg" })).toMatchObject({ status: 415 });
    expect(await post(clip.slice(0, 200))).toMatchObject({ status: 400, body: { error: "invalidClip" } });
    expect(await post(clip, { contentType: "audio/mp4" })).toMatchObject({ status: 400, body: { error: "invalidClip" } });
    expect(await post(new Uint8Array(0))).toMatchObject({ status: 400, body: { error: "invalidClip" } });
    expect(stack.fake.transcriptions).toEqual([]);
    stack.fake.set({ transcriber: () => ok(130) });
    expect(await post(clip)).toMatchObject({ status: 413, body: { error: "clipTooLong" } });
    const { rows } = await database.query<{ seconds: string }>("SELECT seconds::text FROM usage_records WHERE assistant_id = $1 AND kind = 'dictation'", [stack.assistant.assistantID]);
    expect(rows).toEqual([{ seconds: "130.000" }]);
  });

  it("refuses a second dictation by the same End User across clients and Assistants of one Organization, never another End User's", { timeout: 60_000 }, async () => {
    stack = await dictationStack();
    const other = await createTestAssistant(stack.service.url, stack.key, testDocument({ dictation: true }));
    stack.fake.set({ transcriber: () => ({ ...ok(), delayMs: 400 }) });
    const first = post(clip, { token: await tokenFor(stack.assistant.assistantID, "same-user") });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const second = await post(clip, { token: await tokenFor(other.assistantID, "same-user"), assistantID: other.assistantID });
    const stranger = await post(clip, { token: await tokenFor(stack.assistant.assistantID, "another-user") });
    const elsewhere = await createTestOrganization(stack.service.url, "Elsewhere", newClerkOrganizationID());
    const theirs = await createTestAssistant(stack.service.url, elsewhere.apiKey.key, testDocument({ dictation: true }));
    const theirToken = (await mintSessionToken({ serviceURL: stack.service.url, apiKey: elsewhere.apiKey.key, assistantID: theirs.assistantID, endUserID: "same-user", promptVariables: { plan: "pro" } })).token;
    expect(await post(clip, { token: theirToken, assistantID: theirs.assistantID })).toMatchObject({ status: 200 });
    expect(second).toMatchObject({ status: 409, body: { error: "dictationInProgress" } });
    expect(stranger).toMatchObject({ status: 200, body: { text: "Hello there" } });
    expect(await first).toMatchObject({ status: 200 });
    expect(await post(clip, { token: await tokenFor(other.assistantID, "same-user"), assistantID: other.assistantID })).toMatchObject({ status: 200 });
  });

  it("maps a busy proxy to busy with a retry time in whole seconds, and every other proxy failure to dictationUnavailable or invalidClip without its body, metering a billed answer without text", { timeout: 60_000 }, async () => {
    stack = await dictationStack();
    const date = new Date(Date.now() + 10_000).toUTCString();
    const cases: [TranscriptionAnswer, number, unknown, (value: string | null) => boolean][] = [
      [{ status: 429, body: { code: "busy" }, headers: { "retry-after": "4" } }, 503, { error: "busy" }, (value) => value === "4"],
      [{ status: 429, body: { code: "busy" }, headers: { "retry-after": date } }, 503, { error: "busy" }, (value) => Number(value) >= 8 && Number(value) <= 10],
      [{ status: 429, body: { code: "rate_limited" } }, 503, { error: "busy" }, (value) => value === "5"],
      [{ status: 429, body: { code: "busy" } }, 502, { error: "dictationUnavailable" }, (value) => value === null],
      [{ status: 502, body: { code: "unverified", error: "secret provider detail" } }, 502, { error: "dictationUnavailable" }, (value) => value === null],
      [{ status: 402, body: { code: "quota" } }, 502, { error: "dictationUnavailable" }, (value) => value === null],
      [{ status: 503, body: { code: "unavailable" } }, 502, { error: "dictationUnavailable" }, (value) => value === null],
      [{ status: 400, body: { code: "invalid_file" } }, 400, { error: "invalidClip" }, (value) => value === null],
      [{ status: 200, body: { usage: { seconds: 2.5, cost: 0 } } }, 502, { error: "dictationUnavailable" }, (value) => value === null],
      [{ status: 400, body: { code: "invalid_request" } }, 502, { error: "dictationUnavailable" }, (value) => value === null],
      [{ status: 307, body: {}, headers: { location: "https://elsewhere.example" } }, 502, { error: "dictationUnavailable" }, (value) => value === null],
    ];
    for (const [answer, status, body, retryAfter] of cases) {
      stack.fake.set({ transcriber: () => answer });
      const refused = await post(clip);
      expect([refused.status, refused.body], JSON.stringify(answer)).toEqual([status, body]);
      expect(retryAfter(refused.retryAfter), `${JSON.stringify(answer)} ${refused.retryAfter}`).toBe(true);
    }
    const { rows } = await database.query<{ seconds: string }>("SELECT seconds::text FROM usage_records WHERE assistant_id = $1", [stack.assistant.assistantID]);
    expect(rows).toEqual([{ seconds: "2.500" }]);
  });

  it("gives up on a proxy slower than the transcription timeout and frees the End User for the next dictation", { timeout: 60_000 }, async () => {
    stack = await dictationStack(300);
    stack.fake.set({ transcriber: () => ({ ...ok(), delayMs: 1_000 }) });
    expect(await post(clip)).toMatchObject({ status: 502, body: { error: "dictationUnavailable" } });
    stack.fake.set({ transcriber: () => ok() });
    expect(await post(clip)).toMatchObject({ status: 200, body: { text: "Hello there" } });
  });
});
