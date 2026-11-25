import { afterEach, describe, expect, it } from "vitest";
import type { Clip } from "../../src/dataset.js";
import { createProxyClient, createScriptedClient, InfraError } from "../../src/transcriptionClient.js";
import type { ProxyReply } from "../helpers/fakeProxy.js";
import { startFakeProxy, transcript } from "../helpers/fakeProxy.js";
import type { FakeProxy } from "../helpers/fakeProxy.js";

const clip: Clip = {
  clipID: "en-1.webm",
  language: "en",
  file: "clips/en-1.webm",
  container: "webm",
  codec: "opus",
  durationSeconds: 3,
  reference: "Create a {payment|pay} link.",
  voice: "Samantha",
  tags: [],
  provenance: { kind: "synthetic-tts", tool: "say", consent: "not applicable" },
};
const audio = new Uint8Array([26, 69, 223, 163, 1, 2, 3]);
const whisper = { modelID: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3" };
const sleeps: number[] = [];
let proxy: FakeProxy | undefined;

afterEach(async () => {
  await proxy?.close();
  proxy = undefined;
  sleeps.length = 0;
});

async function clientFor(replies: ProxyReply[]) {
  proxy = await startFakeProxy((_, count) => replies[Math.min(count, replies.length) - 1] ?? transcript("", "whisper-large-v3"));
  return createProxyClient({
    baseURL: `${proxy.baseURL}/`,
    model: "whisper",
    expected: whisper,
    headers: { "X-Wisp-Proxy-Auth": "Bearer token" },
    retry: { baseDelayMs: 100, sleep: async (milliseconds) => void sleeps.push(milliseconds) },
  });
}

async function failure(promise: Promise<unknown>): Promise<InfraError> {
  const error = await promise.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(InfraError);
  return error as InfraError;
}

describe("createProxyClient", () => {
  it("posts the clip as multipart with the auth header and parses the transcript", async () => {
    const client = await clientFor([transcript("Create a payment link.", "whisper-large-v3", 3)]);
    const result = await client.transcribe(clip, audio, AbortSignal.timeout(5000), 3);
    expect(result).toMatchObject({ text: "Create a payment link.", servedModel: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3", seconds: 3, attempts: 1 });
    expect(result.cost).toBeCloseTo(0.0003);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(proxy?.requests[0]).toMatchObject({ path: "/v1/audio/transcriptions", model: "whisper-large-v3", fileName: "audio.webm" });
    expect(proxy?.requests[0]?.headers["x-wisp-proxy-auth"]).toBe("Bearer token");
  });

  it("retries rate limits and server errors, honouring Retry-After", async () => {
    const client = await clientFor([
      { status: 429, body: JSON.stringify({ error: "busy", code: "busy" }), headers: { "retry-after": "2" } },
      { status: 502, body: JSON.stringify({ error: "upstream", code: "upstream_error" }) },
      transcript("ok", "whisper-large-v3"),
    ]);
    const result = await client.transcribe(clip, audio, AbortSignal.timeout(5000), 3);
    expect(result.attempts).toBe(3);
    expect(sleeps).toEqual([2000, 200]);
  });

  it("reads an HTTP-date Retry-After and gives up after the attempt budget", async () => {
    const date = new Date(Date.now() + 60_000).toUTCString();
    const client = await clientFor([{ status: 429, body: "not json", headers: { "retry-after": date } }]);
    const error = await failure(client.transcribe(clip, audio, AbortSignal.timeout(5000), 2));
    expect(error.kind).toBe("rateLimited");
    expect(sleeps[0]).toBeGreaterThan(50_000);
    expect(proxy?.requests).toHaveLength(2);
  });

  it("never retries when the budget is one attempt", async () => {
    const client = await clientFor([{ status: 503, body: "{}" }]);
    expect((await failure(client.transcribe(clip, audio, AbortSignal.timeout(5000), 1))).kind).toBe("server");
    expect(proxy?.requests).toHaveLength(1);
  });

  it("classifies unverified, timeout, request and response failures without retrying", async () => {
    const cases: [ProxyReply, string][] = [
      [{ status: 502, body: JSON.stringify({ code: "unverified" }) }, "unverified"],
      [{ status: 504, body: JSON.stringify({ code: "timeout" }) }, "timeout"],
      [{ status: 400, body: JSON.stringify({ code: "invalid_file" }) }, "request"],
      [{ status: 200, body: "{not json" }, "malformedResponse"],
      [{ status: 200, body: JSON.stringify({ text: "hi" }) }, "malformedResponse"],
      [transcript("hi", "voxtral-test"), "servedModelMismatch"],
      [transcript("hi", "whisper-large-v3", 30), "usageMismatch"],
      [transcript("hi", "whisper-large-v3", 0), "usageMismatch"],
    ];
    for (const [reply, kind] of cases) {
      const client = await clientFor([reply]);
      expect((await failure(client.transcribe(clip, audio, AbortSignal.timeout(5000), 3))).kind).toBe(kind);
      expect(proxy?.requests).toHaveLength(1);
      await proxy?.close();
      proxy = undefined;
    }
  });

  it("reports an aborted request as a timeout", async () => {
    const client = await clientFor([{ ...transcript("late", "whisper-large-v3"), delayMs: 500 }]);
    expect((await failure(client.transcribe(clip, audio, AbortSignal.timeout(50), 3))).kind).toBe("timeout");
  });

  it("treats an unexpected provider or upstream model as a routing mismatch", async () => {
    proxy = await startFakeProxy(() => transcript("hi", "whisper-large-v3"));
    const options = { baseURL: proxy.baseURL, model: "whisper", headers: {}, retry: { baseDelayMs: 1, sleep: async () => undefined } };
    const expected = createProxyClient({ ...options, expected: whisper });
    expect((await expected.transcribe(clip, audio, AbortSignal.timeout(5000), 1)).upstreamModel).toBe("openai/whisper-large-v3");
    const otherModel = createProxyClient({ ...options, expected: { ...whisper, upstreamModel: "openai/whisper-small" } });
    expect((await failure(otherModel.transcribe(clip, audio, AbortSignal.timeout(5000), 3))).kind).toBe("servedModelMismatch");
    const otherProvider = createProxyClient({ ...options, expected: { ...whisper, provider: "tinfoil" } });
    expect((await failure(otherProvider.transcribe(clip, audio, AbortSignal.timeout(5000), 3))).message).toMatch(/got whisper-large-v3 \(redpill openai\/whisper-large-v3\)/);
  });

  it("sends the proxy's catalogue model id, because the route refuses a candidate's short name", async () => {
    proxy = await startFakeProxy(() => transcript("hi", "whisper-large-v3"));
    const options = { baseURL: proxy.baseURL, model: "whisper", headers: {}, retry: { baseDelayMs: 1, sleep: async () => undefined } };
    const byName = createProxyClient({ ...options, expected: { ...whisper, modelID: "whisper" } });
    expect(await failure(byName.transcribe(clip, audio, AbortSignal.timeout(5000), 3))).toMatchObject({ kind: "request", message: "HTTP 400 invalid_request" });
    const byID = createProxyClient({ ...options, expected: whisper });
    expect(await byID.transcribe(clip, audio, AbortSignal.timeout(5000), 1)).toMatchObject({ servedModel: "whisper-large-v3", upstreamModel: "openai/whisper-large-v3" });
    expect(proxy.requests.map((request) => request.model)).toEqual(["whisper", "whisper-large-v3"]);
  });

  it("refuses redirects so the auth header never leaves the proxy", async () => {
    const elsewhere = await startFakeProxy(() => transcript("leaked", "whisper-large-v3"));
    const client = await clientFor([{ status: 307, body: "", headers: { location: `${elsewhere.baseURL}/steal` } }]);
    expect((await failure(client.transcribe(clip, audio, AbortSignal.timeout(5000), 1))).kind).toBe("network");
    expect(elsewhere.requests).toHaveLength(0);
    await elsewhere.close();
  });

  it("stops waiting on Retry-After once the request deadline passes", async () => {
    proxy = await startFakeProxy(() => ({ status: 429, body: "{}", headers: { "retry-after": "60" } }));
    const client = createProxyClient({
      baseURL: proxy.baseURL,
      model: "whisper",
      expected: whisper,
      headers: {},
      retry: { baseDelayMs: 1, sleep: (milliseconds, signal) => new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error(String(milliseconds))))) },
    });
    const startedAt = Date.now();
    expect((await failure(client.transcribe(clip, audio, AbortSignal.timeout(200), 3))).kind).toBe("timeout");
    expect(Date.now() - startedAt).toBeLessThan(5000);
  });

  it("reports an unreachable proxy as a network error", async () => {
    const client = createProxyClient({ baseURL: "http://127.0.0.1:9", model: "whisper", expected: whisper, headers: {}, retry: { baseDelayMs: 1, sleep: async () => undefined } });
    expect((await failure(client.transcribe(clip, audio, AbortSignal.timeout(5000), 2))).kind).toBe("network");
  });
});

describe("createScriptedClient", () => {
  it("answers the reference for the oracle and nothing for the null client", async () => {
    const signal = AbortSignal.timeout(1000);
    expect((await createScriptedClient("oracle").transcribe(clip, audio, signal, 1)).text).toBe("Create a payment link.");
    expect(await createScriptedClient("null").transcribe(clip, audio, signal, 1)).toMatchObject({ text: "", servedModel: "null", seconds: 3 });
  });
});
