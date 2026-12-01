import { fromB64u, fromBase64, toB64u } from "@usewisp/embed-protocol/channelBytes";
import { generateChannelKeyPair, keyHash } from "@usewisp/embed-protocol/channelKeys";
import { afterEach, describe, expect, it } from "vitest";
import { createGate, startHarness } from "../helpers/channelHarness.js";
import type { Harness } from "../helpers/channelHarness.js";
import { exchange, fakeQuoteLength, fakeQuoteSource, openChannel, postHandshake } from "../helpers/fakeEnclave.js";
import type { Attestation } from "../../src/quoteSource.js";

const exposed = { "access-control-allow-origin": "*", "access-control-expose-headers": "Retry-After", "cache-control": "no-store" };

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function handshakeBody(overrides: Record<string, unknown> = {}): Promise<string> {
  const pair = await generateChannelKeyPair();
  return JSON.stringify({ v: 1, nonce: toB64u(new Uint8Array(32).fill(7)), client_key: toB64u(pair.publicKey), ...overrides });
}

async function refusal(response: Response): Promise<{ status: number; error: unknown; retryAfter: string | null; cors: Record<string, string | null> }> {
  const cors = Object.fromEntries(Object.keys(exposed).map((name) => [name, response.headers.get(name)]));
  return { status: response.status, error: ((await response.json()) as { error: unknown }).error, retryAfter: response.headers.get("retry-after"), cors };
}

describe("the handshake", () => {
  it("answers the section 3.2 JSON with a fresh key and channel ID every time", async () => {
    harness = await startHarness();
    const first = await openChannel(harness.url);
    const second = await openChannel(harness.url);
    expect(Object.keys(first.answer).sort()).toEqual(["channel_id", "enclave_key", "event_log", "info", "quote", "v"]);
    expect(first.answer.v).toBe(1);
    expect(fromB64u(first.answer.channel_id)?.length).toBe(16);
    expect(first.enclaveKey.length).toBe(65);
    expect(first.enclaveKey[0]).toBe(4);
    expect(first.answer.info).toEqual({ compose_hash: "ab".repeat(32), app_compose: '{"services":{}}' });
    expect(Buffer.from(first.answer.event_log, "base64").toString("utf8")).toBe("[]");
    expect(second.answer.enclave_key).not.toBe(first.answer.enclave_key);
    expect(second.answer.channel_id).not.toBe(first.answer.channel_id);
  });

  it("puts the key hash and the nonce in the quote's report data at offset 568", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const quote = fromBase64(channel.answer.quote) ?? new Uint8Array(0);
    expect(quote.length).toBe(fakeQuoteLength);
    expect(Buffer.from(quote.subarray(568, 600)).equals(Buffer.from(await keyHash(channel.enclaveKey)))).toBe(true);
    expect(Buffer.from(quote.subarray(600, 632)).equals(Buffer.from(channel.nonce))).toBe(true);
    expect(harness.quotes.requested).toHaveLength(1);
  });

  it("opens a channel whose keys the client shares", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const reply = await exchange(channel, 0, { method: "GET", path: "/echo/keys", headers: {} });
    expect(reply.head.status).toBe(200);
    expect(reply.fin).toBe(true);
  });

  it("refuses a malformed handshake with bad_handshake and asks for no quote", async () => {
    harness = await startHarness();
    const valid = JSON.parse(await handshakeBody()) as { client_key: string };
    const key = fromB64u(valid.client_key) ?? new Uint8Array(0);
    const offCurve = new Uint8Array(65);
    offCurve[0] = 4;
    const compressed = key.slice(0, 33);
    compressed[0] = 2;
    const bodies = [
      "not json",
      "[]",
      await handshakeBody({ v: 2 }),
      await handshakeBody({ v: "1" }),
      await handshakeBody({ nonce: toB64u(new Uint8Array(31)) }),
      await handshakeBody({ nonce: toB64u(new Uint8Array(33)) }),
      await handshakeBody({ nonce: `${toB64u(new Uint8Array(32))}=` }),
      await handshakeBody({ client_key: toB64u(key.slice(0, 64)) }),
      await handshakeBody({ client_key: toB64u(Uint8Array.of(5, ...key.slice(1))) }),
      await handshakeBody({ client_key: toB64u(offCurve) }),
      await handshakeBody({ client_key: toB64u(compressed) }),
      await handshakeBody({ client_key: undefined }),
      `{"v":1,"pad":"${"x".repeat(5000)}"}`,
    ];
    for (const body of bodies) {
      expect(await refusal(await postHandshake(harness.url, body))).toEqual({ status: 400, error: "bad_handshake", retryAfter: null, cors: exposed });
    }
    expect(harness.quotes.requested).toHaveLength(0);
  });

  it("answers attestation_unavailable when no quote can be made, and registers nothing", async () => {
    harness = await startHarness();
    harness.quotes.failing = true;
    expect(await refusal(await postHandshake(harness.url, await handshakeBody()))).toEqual({ status: 503, error: "attestation_unavailable", retryAfter: null, cors: exposed });
    expect(harness.logs).toEqual([{ route: "handshake", status: 503, durationMs: expect.any(Number), channelError: "attestation_unavailable" }]);
  });

  it("answers busy with a whole-second Retry-After once the token bucket is empty, and again after a refill", async () => {
    harness = await startHarness({ limits: { handshakesPerSecond: 0.5, handshakeBurst: 2 } });
    await openChannel(harness.url);
    await openChannel(harness.url);
    expect(await refusal(await postHandshake(harness.url, await handshakeBody()))).toEqual({ status: 429, error: "busy", retryAfter: "2", cors: exposed });
    harness.clock.now = 1500;
    expect(await refusal(await postHandshake(harness.url, await handshakeBody()))).toEqual({ status: 429, error: "busy", retryAfter: "1", cors: exposed });
    harness.clock.now = 2000;
    await openChannel(harness.url);
    expect(harness.quotes.requested).toHaveLength(3);
  });

  it("answers busy while too many quotes are pending, without spending a token", async () => {
    harness = await startHarness({ limits: { maxPendingQuotes: 1, handshakeBurst: 2 } });
    const gate = createGate();
    harness.quotes.hold(gate.opened);
    const pending = openChannel(harness.url);
    while (harness.quotes.requested.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(await refusal(await postHandshake(harness.url, await handshakeBody()))).toEqual({ status: 429, error: "busy", retryAfter: "1", cors: exposed });
    gate.open();
    await pending;
    await openChannel(harness.url);
  });

  it("answers busy when every channel in a full table holds an open response, and evicts once one ends", async () => {
    harness = await startHarness({ limits: { maxChannels: 1 } });
    const channel = await openChannel(harness.url);
    const held = exchange(channel, 0, { method: "GET", path: "/blocked", headers: {} });
    while (harness.controls.calls.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(await refusal(await postHandshake(harness.url, await handshakeBody()))).toEqual({ status: 429, error: "busy", retryAfter: "1", cors: exposed });
    expect(harness.quotes.requested).toHaveLength(1);
    harness.controls.blocked.open();
    expect((await held).text).toBe("released");
    await openChannel(harness.url);
    await expect(exchange(channel, 1, { method: "GET", path: "/echo/evicted", headers: {} })).rejects.toThrow("The tunnel answered 404");
  });

  it("answers busy when the table filled with held channels while the quote was made", async () => {
    harness = await startHarness({ limits: { maxChannels: 1 } });
    const channel = await openChannel(harness.url);
    const gate = createGate();
    harness.quotes.hold(gate.opened);
    const pending = postHandshake(harness.url, await handshakeBody());
    while (harness.quotes.requested.length === 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const held = exchange(channel, 0, { method: "GET", path: "/blocked", headers: {} });
    while (harness.controls.calls.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    gate.open();
    expect(await refusal(await pending)).toEqual({ status: 429, error: "busy", retryAfter: "1", cors: exposed });
    harness.controls.blocked.open();
    await held;
  });

  it("answers a bare 500 with the CORS headers when the handshake fails unexpectedly", async () => {
    const quotes = fakeQuoteSource();
    harness = await startHarness({ quotes: { ...quotes, quote: async () => ({}) as Attestation } });
    const response = await postHandshake(harness.url, await handshakeBody());
    expect([response.status, await response.text(), response.headers.get("access-control-allow-origin"), response.headers.get("access-control-expose-headers")]).toEqual([500, "", "*", "Retry-After"]);
    expect(harness.logs.map(({ route, status }) => [route, status])).toEqual([["handshake", 500]]);
  });
});
