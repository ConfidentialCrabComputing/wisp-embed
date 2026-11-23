import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { installFakeMicrophone } from "../../../sdk/tests/helpers/fakeMicrophone.js";
import type { FakeMicrophone } from "../../../sdk/tests/helpers/fakeMicrophone.js";
import { call, operatorToken, testDocument } from "../helpers/api.js";
import { serviceFetch } from "../helpers/sealed.js";
import { databaseURL, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const clips = new URL("../../../../evals/dictation/data/clips/", import.meta.url);
const webmClip = new Uint8Array(readFileSync(new URL("en-1-sarah.webm", clips)));
const mp4Clip = new Uint8Array(readFileSync(new URL("en-1-george.mp4", clips)));
const sent: Record<string, Uint8Array> = { "audio/webm": webmClip, "audio/mp4": mp4Clip };
let stack: Stack;
let microphone: FakeMicrophone | undefined;
let database: pg.Pool;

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

async function withDictation(dictation: boolean): Promise<void> {
  expect((await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ dictation }) })).status).toBe(200);
}

async function dictate(bytes: Uint8Array, mimeTypes?: string[]) {
  microphone?.uninstall();
  microphone = installFakeMicrophone({ bytes, mimeTypes });
  await stack.client.dictation.start();
  await waitForState("recording");
  stack.client.dictation.stop();
  await waitForState("idle");
  return stack.client.dictation.getSnapshot().result;
}

async function waitForState(state: string): Promise<void> {
  for (let tries = 0; tries < 400 && stack.client.dictation.getSnapshot().state !== state; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function postClip(bytes: Uint8Array, contentType: string, token: string): Promise<Response> {
  return serviceFetch(`${stack.service.url}/v1/assistants/${stack.assistant.assistantID}/dictations`, { method: "POST", headers: { "content-type": contentType, authorization: `Bearer ${token}` }, body: new Uint8Array(bytes) });
}

describe("dictation end to end", () => {
  it("sends WebM and MP4 clips to the proxy unchanged under the configured model, returns the text and records the seconds", { timeout: 60_000 }, async () => {
    stack = await startStack();
    await withDictation(true);
    expect(await dictate(webmClip)).toEqual({ kind: "text", text: "Create a payment link for Northwind Bakery." });
    expect(await dictate(mp4Clip, ["audio/mp4"])).toEqual({ kind: "text", text: "Create a payment link for Northwind Bakery." });
    expect(stack.fake.transcriptions.map((input) => [input.model, input.mediaType, input.fields, Buffer.compare(input.bytes, Buffer.from(sent[input.mediaType] ?? new Uint8Array(0)))])).toEqual([
      ["whisper-large-v3", "audio/webm", ["model", "file"], 0],
      ["whisper-large-v3", "audio/mp4", ["model", "file"], 0],
    ]);
    const { rows } = await database.query<{ kind: string; seconds: string; input_tokens: number; model_id: string }>(
      "SELECT kind, seconds::text, input_tokens, model_id FROM usage_records WHERE assistant_id = $1 ORDER BY created_at",
      [stack.assistant.assistantID],
    );
    expect(rows).toEqual([
      { kind: "dictation", seconds: "3.700", input_tokens: 0, model_id: "whisper-large-v3" },
      { kind: "dictation", seconds: "3.700", input_tokens: 0, model_id: "whisper-large-v3" },
    ]);
    const usage = await call<{ assistants: { assistantID: string; dictatedSeconds: number; inputTokens: number }[] }>(stack.service.url, "GET", "/v1/usage", { key: stack.key });
    expect(usage.body.assistants.find((assistant) => assistant.assistantID === stack.assistant.assistantID)).toMatchObject({ dictatedSeconds: 7.4, inputTokens: 0 });
    const report = await call<{ rows: { assistantID: string; modelID: string; dictatedSeconds: number }[] }>(stack.service.url, "GET", "/v1/operator/usage", { operator: operatorToken });
    expect(report.body.rows.filter((row) => row.assistantID === stack.assistant.assistantID)).toEqual([expect.objectContaining({ modelID: "whisper-large-v3", dictatedSeconds: 7.4 })]);
  });

  it("refuses an Assistant with dictation off in the SDK before the microphone, and in the service with 403", { timeout: 60_000 }, async () => {
    stack = await startStack();
    expect(await dictate(webmClip)).toEqual({ kind: "refused", reason: "dictationOff" });
    expect(microphone?.requests).toBe(0);
    const refused = await postClip(webmClip, "audio/webm", await stack.token());
    expect([refused.status, await refused.json()]).toEqual([403, { error: "dictationOff" }]);
    expect(stack.fake.transcriptions).toEqual([]);
  });

  it("asks the proxy for the configured model, and returns no text when the answer names another model, provider or upstream model", { timeout: 60_000 }, async () => {
    stack = await startStack({ transcription: { modelID: "voxtral-small", provider: "redpill", upstreamModel: "mistralai/voxtral-small-24b-2507", timeoutMs: 5_000 } });
    await withDictation(true);
    const answers = [
      { model: "voxtral-small", provider: "redpill", upstreamModel: "mistralai/voxtral-small-24b-2507" },
      { model: "whisper-large-v3", provider: "redpill", upstreamModel: "mistralai/voxtral-small-24b-2507" },
      { model: "voxtral-small", provider: "other", upstreamModel: "mistralai/voxtral-small-24b-2507" },
      { model: "voxtral-small", provider: "redpill", upstreamModel: "openai/whisper-large-v3" },
    ];
    const outcomes: unknown[] = [];
    for (const identity of answers) {
      stack.fake.set({ transcriber: () => ({ status: 200, body: { text: "Hallo", ...identity, usage: { seconds: 2, cost: 0 } } }) });
      const answer = await postClip(webmClip, "audio/webm", await stack.token());
      outcomes.push([answer.status, await answer.json()]);
    }
    expect(outcomes).toEqual([[200, { text: "Hallo" }], [502, { error: "dictationUnavailable" }], [502, { error: "dictationUnavailable" }], [502, { error: "dictationUnavailable" }]]);
    expect(stack.fake.transcriptions.map((input) => input.model)).toEqual(["voxtral-small", "voxtral-small", "voxtral-small", "voxtral-small"]);
    const { rows } = await database.query<{ seconds: string }>("SELECT seconds::text FROM usage_records WHERE assistant_id = $1 AND kind = 'dictation'", [stack.assistant.assistantID]);
    expect(rows.map((row) => row.seconds)).toEqual(["2.000", "2.000", "2.000", "2.000"]);
  });
});
