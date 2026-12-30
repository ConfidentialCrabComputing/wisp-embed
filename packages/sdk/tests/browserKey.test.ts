import { afterEach, describe, expect, it, vi } from "vitest";
import { browserKeyHeader, browserSessionTokenPath, verifyProof } from "@usewisp/embed-protocol/browserKey";
import type { ProofPurpose } from "@usewisp/embed-protocol/browserKey";
import { fromB64u, toB64u } from "@usewisp/embed-protocol/channelBytes";
import { tokenExpired } from "@usewisp/embed-protocol/sessionToken";
import { handshakeWaitMs } from "@usewisp/embed-protocol/channelConstants";
import { RequestFailed, createTransport, failureOf, isResponse } from "../src/transport.js";
import { createBrowserKeyAccess } from "../src/browserKeyAccess.js";
import { createMemoryKeyStore } from "../src/browserKeyStore.js";
import type { BrowserKeyStore } from "../src/browserKeyStore.js";
import { channelError, echo, eventStream, fakeEnclave, hang } from "./helpers/fakeEnclave.js";
import type { FakeEnclave, TunnelScript } from "./helpers/fakeEnclave.js";

const serviceURL = "http://127.0.0.1:8787";
const assistantID = "6f1c2b9e-4a7d-4e3b-9c51-2d8e7f0a1b34";
const closers: (() => void)[] = [];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) {
    close();
  }
});

function answering(status: number, body: unknown, headers: Record<string, string> = {}): TunnelScript {
  return async (call) => eventStream((await call.frames({ status, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })).join(""));
}

function minted(token = "wst_first"): TunnelScript {
  return answering(201, { token, expiresIn: 900 });
}

function transportOn(enclave: FakeEnclave, service = serviceURL) {
  const transport = createTransport({ serviceURL: service, assistantID, verification: "off", fetch: enclave.fetch });
  closers.push(transport.close);
  return transport;
}

async function proven(enclave: FakeEnclave, index: number, purpose: ProofPurpose): Promise<string | undefined> {
  const request = enclave.opened[index];
  const key = await verifyProof(request?.head.headers[browserKeyHeader], purpose, fromB64u(request?.channelID ?? "") ?? new Uint8Array(0), assistantID);
  if (!key) {
    return undefined;
  }
  return toB64u(key);
}

describe("a client without getSessionToken", () => {
  it("mints its token through the channel with a proof for that channel, then proves every request with the same key", async () => {
    const enclave = fakeEnclave();
    enclave.tunnels.push(minted());
    const transport = transportOn(enclave);
    const answer = await transport.send("/v1/items", { method: "GET" });
    expect(isResponse(answer) && answer.status).toBe(200);
    expect(enclave.opened.map((request) => [request.head.method, request.head.path, request.head.headers.authorization])).toEqual([
      ["POST", browserSessionTokenPath(assistantID), undefined],
      ["GET", "/v1/items", "Bearer wst_first"],
    ]);
    const key = await proven(enclave, 0, "sessionToken");
    expect(key).toEqual(expect.any(String));
    expect(await proven(enclave, 1, "request")).toBe(key);
    expect(enclave.handshakeCount()).toBe(1);
  });

  it("sends the mint once more on a new channel when the channel rejected it unread", async () => {
    const enclave = fakeEnclave();
    enclave.tunnels.push(() => channelError("unknown_channel"), minted());
    const transport = transportOn(enclave);
    expect(isResponse(await transport.send("/v1/items", { method: "GET" }))).toBe(true);
    expect(enclave.handshakeCount()).toBe(2);
    expect(enclave.opened.map((request) => request.head.path)).toEqual([browserSessionTokenPath(assistantID), browserSessionTokenPath(assistantID), "/v1/items"]);
    expect(enclave.opened[0]?.channelID).not.toBe(enclave.opened[1]?.channelID);
    expect(await proven(enclave, 1, "sessionToken")).toBe(await proven(enclave, 0, "sessionToken"));
  });

  it("reports a refused mint with its status, its code and, for a 429, its retry time", async () => {
    const enclave = fakeEnclave();
    enclave.tunnels.push(answering(429, { error: "sessionTokensBusy" }, { "retry-after": "30" }), answering(409, { error: "sessionTokenRequired" }));
    const transport = transportOn(enclave);
    const before = Date.now();
    const busy = await failureOf(await transport.send("/v1/items", { method: "GET" }));
    expect(busy).toMatchObject({ reason: "refused", httpStatus: 429, code: "sessionTokensBusy" });
    expect(new Date(busy.retryAt ?? "").getTime()).toBeGreaterThanOrEqual(before + 30_000);
    expect(await failureOf(await transport.send("/v1/items", { method: "GET" }))).toMatchObject({ httpStatus: 429, retryAt: busy.retryAt });
    expect(enclave.opened).toHaveLength(1);
    vi.spyOn(Date, "now").mockReturnValue(new Date(busy.retryAt ?? "").getTime());
    const required = await failureOf(await transport.send("/v1/items", { method: "GET" }));
    expect([required.reason, required.httpStatus, required.code, required.retryAt]).toEqual(["refused", 409, "sessionTokenRequired", undefined]);
    expect(await failureOf(await transport.send("/v1/items", { method: "GET" }))).toBe(required);
    expect(enclave.opened).toHaveLength(2);
  });

  it("keeps its token when a renewal is refused, sends no mint before the retry time, and stops ten seconds before its expiry", async () => {
    const enclave = fakeEnclave();
    enclave.tunnels.push(minted(), echo, answering(429, { error: "sessionTokensBusy" }, { "retry-after": "60" }), echo, echo);
    const transport = transportOn(enclave);
    const start = Date.now();
    const at = (ms: number) => vi.spyOn(Date, "now").mockReturnValue(start + ms);
    expect(isResponse(await transport.send("/v1/items", { method: "GET" }))).toBe(true);
    at(14 * 60_000);
    expect(isResponse(await transport.send("/v1/items", { method: "GET" }))).toBe(true);
    at(14 * 60_000 + 30_000);
    expect(isResponse(await transport.send("/v1/items", { method: "GET" }))).toBe(true);
    expect(enclave.opened.map((request) => request.head.headers.authorization ?? request.head.path)).toEqual([
      browserSessionTokenPath(assistantID),
      "Bearer wst_first",
      browserSessionTokenPath(assistantID),
      "Bearer wst_first",
      "Bearer wst_first",
    ]);
    at(14 * 60_000 + 51_000);
    expect(await failureOf(await transport.send("/v1/items", { method: "GET" }))).toMatchObject({ httpStatus: 429, code: "sessionTokensBusy" });
    expect(enclave.opened).toHaveLength(5);
  });

  it("mints a new token on tokenExpired and keeps its channel", async () => {
    const enclave = fakeEnclave();
    enclave.tunnels.push(minted(), answering(401, { error: tokenExpired }), minted("wst_second"));
    const transport = transportOn(enclave);
    expect(isResponse(await transport.send("/v1/items", { method: "GET" }))).toBe(true);
    expect(enclave.opened.map((request) => request.head.headers.authorization)).toEqual([undefined, "Bearer wst_first", undefined, "Bearer wst_second"]);
    expect([enclave.handshakeCount(), new Set(enclave.opened.map((request) => request.channelID)).size]).toEqual([1, 1]);
  });

  it("shares one key with every client of the page for the same service and Assistant, and only with them", async () => {
    const enclave = fakeEnclave();
    enclave.tunnels.push(minted(), minted(), minted());
    await Promise.all([transportOn(enclave).send("/v1/items", { method: "GET" }), transportOn(enclave).send("/v1/items", { method: "GET" })]);
    await transportOn(enclave, "http://localhost:8787").send("/v1/items", { method: "GET" });
    const mints = [...enclave.opened.keys()].filter((index) => enclave.opened[index]?.head.path === browserSessionTokenPath(assistantID));
    const keys = await Promise.all(mints.map((index) => proven(enclave, index, "sessionToken")));
    expect(keys).toHaveLength(3);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("keeps one key per local scope across clients and reloads, apart from another scope and from the default key, and never sends the scope", async () => {
    const enclave = fakeEnclave();
    const outer: string[] = [];
    const recording: typeof fetch = async (input, init) => {
      outer.push(`${String(input)} ${JSON.stringify(init?.headers ?? {})}`);
      return enclave.fetch(input, init);
    };
    const pairs = new Map<string, CryptoKeyPair>();
    const page = (): BrowserKeyStore => ({
      read: async (slot) => pairs.get(slot),
      keepFirst: async (slot, pair) => {
        const kept = pairs.get(slot) ?? pair;
        pairs.set(slot, kept);
        return kept;
      },
    });
    const scopes = ["0xaaaa", "0xbbbb", undefined, "0xaaaa"];
    const keys: (string | undefined)[] = [];
    for (const scope of scopes) {
      const store = page();
      for (let client = 0; client < 2; client += 1) {
        enclave.tunnels.push(minted());
        const transport = createTransport({ serviceURL, assistantID, verification: "off", fetch: recording, browserKeyStore: store, browserKeyScope: scope });
        closers.push(transport.close);
        await transport.send("/v1/items", { method: "GET" });
        keys.push(await proven(enclave, enclave.opened.length - 2, "sessionToken"));
      }
    }
    expect(keys[0]).toBe(keys[1]);
    expect(keys[6]).toBe(keys[0]);
    expect(new Set([keys[0], keys[2], keys[4]]).size).toBe(3);
    expect(new Set(keys.slice(2, 4)).size).toBe(1);
    expect(new Set(keys.slice(4, 6)).size).toBe(1);
    const slots = [...pairs.keys()];
    expect(slots).toHaveLength(3);
    expect(slots).toContain(`${serviceURL} ${assistantID}`);
    expect(slots).toContain(`${serviceURL} ${assistantID} scope UuTY3G6Smt7qmbIn8ZA8Zi1wlFEt2QApyjUyfnEyCiY`);
    const sent = JSON.stringify([outer, enclave.opened]);
    for (const text of [...slots, ...outer, sent]) {
      expect(text).not.toMatch(/aaaa|bbbb/);
    }
  });

  it("refuses a local scope with getSessionToken, one that is not a string, an empty one, and one with a lone surrogate that UTF-8 cannot keep apart", () => {
    const getSessionToken = async () => ({ token: "wst_test", expiresIn: 900 });
    expect(() => createTransport({ serviceURL, assistantID, verification: "off", getSessionToken, browserKeyScope: "0xaaaa" })).toThrow(TypeError);
    expect(() => createTransport({ serviceURL, assistantID, verification: "off", browserKeyScope: "" })).toThrow(RangeError);
    expect(() => createTransport({ serviceURL, assistantID, verification: "off", browserKeyScope: null as unknown as string })).toThrow(TypeError);
    expect(() => createTransport({ serviceURL, assistantID, verification: "off", browserKeyScope: "0xaaaa\uD800" })).toThrow(RangeError);
    closers.push(createTransport({ serviceURL, assistantID, verification: "off", browserKeyScope: "wallet \uD83E\uDD8A" }).close);
  });

  it("answers a mint the channel could not carry as the request's own channel failure, which the status feed sees", async () => {
    const enclave = fakeEnclave();
    enclave.tunnels.push(() => channelError("busy", { "retry-after": "5" }));
    const transport = transportOn(enclave);
    const answer = await transport.send("/v1/items", { method: "GET" });
    expect(answer).toMatchObject({ failure: "busy", retryAt: expect.any(Number) });
    expect(transport.statusFeed.get()).toMatchObject({ state: "unavailable" });
    expect((await failureOf(answer)).reason).toBe("busy");
  });

  it("shows a mint the service failed in the status feed, as any answer of the service", async () => {
    const frozen = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(frozen);
    const enclave = fakeEnclave();
    enclave.tunnels.push(answering(503, { error: "internalError" }, { "retry-after": "7" }));
    const transport = transportOn(enclave);
    const failed = await failureOf(await transport.send("/v1/items", { method: "GET" }));
    expect([failed.reason, failed.httpStatus]).toEqual(["refused", 503]);
    const shown = transport.statusFeed.get();
    expect(shown).toMatchObject({ state: "unavailable", retryAt: failed.retryAt });
    clock.mockReturnValue(frozen + 5_000);
    expect(await failureOf(await transport.send("/v1/items", { method: "GET" }))).toBe(failed);
    expect([enclave.opened.length, transport.statusFeed.get()]).toEqual([1, shown]);
  });

  it("keeps the client status when the mint answers 201 with a body it cannot read", async () => {
    const enclave = fakeEnclave();
    enclave.tunnels.push(() => channelError("busy", { "retry-after": "5" }), answering(201, { token: "" }));
    const transport = transportOn(enclave);
    await transport.send("/v1/items", { method: "GET" });
    expect(transport.statusFeed.get()).toMatchObject({ state: "unavailable" });
    const failed = await failureOf(await transport.send("/v1/items", { method: "GET" }));
    expect(failed.reason).toBe("protocolError");
    expect(transport.statusFeed.get()).toMatchObject({ state: "unavailable" });
  });

  it("answers a mint the channel rejected twice as channelFailed, since the request itself never left", async () => {
    const enclave = fakeEnclave();
    enclave.tunnels.push(() => channelError("unknown_channel"), () => channelError("unknown_channel"));
    expect(await transportOn(enclave).send("/v1/items", { method: "POST", body: "{}" })).toEqual({ failure: "channelFailed" });
    expect(enclave.opened.map((request) => request.head.path)).toEqual([browserSessionTokenPath(assistantID), browserSessionTokenPath(assistantID)]);
  });

  it("answers a mint lost after it left as channelFailed, since the request itself never left", async () => {
    const enclave = fakeEnclave();
    enclave.tunnels.push(() => new Response("broken", { status: 200, headers: { "content-type": "text/event-stream" } }));
    const answer = await transportOn(enclave).send("/v1/items", { method: "POST", body: "{}" });
    expect(answer).toEqual({ failure: "channelFailed" });
    expect(enclave.opened.map((request) => request.head.path)).toEqual([browserSessionTokenPath(assistantID)]);
  });

  it("answers a mint whose answer breaks off as channelFailed, which the status feed sees", async () => {
    const enclave = fakeEnclave();
    enclave.tunnels.push(async (call) => {
      const frames = await call.frames({ status: 201, headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "wst_first", expiresIn: 900 }) }, 8);
      return eventStream(frames.slice(0, -1).join(""));
    });
    const transport = transportOn(enclave);
    expect(await transport.send("/v1/items", { method: "POST", body: "{}" })).toEqual({ failure: "channelFailed" });
    expect(transport.statusFeed.get()).toMatchObject({ state: "unavailable" });
  });

  it("answers a failed signature as channelFailed, not as an abort", async () => {
    const enclave = fakeEnclave();
    enclave.tunnels.push(minted());
    const transport = transportOn(enclave);
    expect(isResponse(await transport.send("/v1/items", { method: "GET" }))).toBe(true);
    vi.spyOn(crypto.subtle, "sign").mockRejectedValueOnce(new Error("signing failed"));
    const other = transportOn(enclave, "http://localhost:8787");
    expect(await other.send("/v1/items", { method: "GET" })).toEqual({ failure: "channelFailed" });
  });

  const mintWaitMs = 3 * handshakeWaitMs;

  it("gives up a mint that stalls as channelFailed once the mint wait passes, and mints again for the next request", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const enclave = fakeEnclave();
    enclave.tunnels.push((call) => hang(call.signal), minted());
    const transport = transportOn(enclave);
    const startedAt = Date.now();
    const first = transport.send("/v1/items", { method: "GET" });
    let settled = false;
    void first.then(() => {
      settled = true;
    });
    await vi.waitFor(() => expect(enclave.opened).toHaveLength(1), { interval: 5 });
    await vi.advanceTimersByTimeAsync(startedAt + handshakeWaitMs + 1 - Date.now());
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(startedAt + mintWaitMs - Date.now());
    expect(await first).toEqual({ failure: "channelFailed" });
    expect(isResponse(await transport.send("/v1/items", { method: "GET" }))).toBe(true);
    expect(enclave.opened.map((request) => request.head.path)).toEqual([browserSessionTokenPath(assistantID), browserSessionTokenPath(assistantID), "/v1/items"]);
  });

  it("gives up a mint whose proof stalls as channelFailed once the mint wait passes, so no request waits for it forever", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const enclave = fakeEnclave();
    const transport = transportOn(enclave);
    const sign = vi.spyOn(crypto.subtle, "sign").mockImplementationOnce(() => new Promise<ArrayBuffer>(() => undefined));
    const startedAt = Date.now();
    const first = transport.send("/v1/items", { method: "GET" });
    await vi.waitFor(() => expect(sign).toHaveBeenCalled(), { interval: 5 });
    await vi.advanceTimersByTimeAsync(startedAt + mintWaitMs - Date.now());
    expect(await first).toEqual({ failure: "channelFailed" });
    const second = transport.send("/v1/items", { method: "GET" });
    await vi.advanceTimersByTimeAsync(mintWaitMs);
    expect(await second).toEqual({ failure: "channelFailed" });
  });

  it("answers aborted when the client closes during a stalled mint", async () => {
    const enclave = fakeEnclave();
    enclave.tunnels.push((call) => hang(call.signal));
    const transport = transportOn(enclave);
    const first = transport.send("/v1/items", { method: "GET" });
    await vi.waitFor(() => expect(enclave.opened).toHaveLength(1));
    transport.close();
    expect(await first).toEqual({ failure: "aborted" });
  });

  it("does not renew its token on a timer, and mints again only when a request needs a token", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const enclave = fakeEnclave();
    enclave.tunnels.push(minted(), echo, minted("wst_second"));
    const transport = transportOn(enclave);
    expect(isResponse(await transport.send("/v1/items", { method: "GET" }))).toBe(true);
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(enclave.opened.filter((request) => request.head.path === browserSessionTokenPath(assistantID))).toHaveLength(1);
    expect(isResponse(await transport.send("/v1/items", { method: "GET" }))).toBe(true);
    expect(enclave.opened.map((request) => request.head.headers.authorization).filter((value) => value !== undefined)).toEqual(["Bearer wst_first", "Bearer wst_second"]);
  });

  it("signs again on the same channel after a signature failed", async () => {
    const enclave = fakeEnclave();
    enclave.tunnels.push(minted());
    const transport = transportOn(enclave);
    const sign = vi.spyOn(crypto.subtle, "sign");
    sign.mockRejectedValueOnce(new Error("signing failed"));
    expect(isResponse(await transport.send("/v1/items", { method: "GET" }))).toBe(false);
    expect(isResponse(await transport.send("/v1/items", { method: "GET" }))).toBe(true);
    expect(enclave.handshakeCount()).toBe(1);
  });

  it("keeps a getSessionToken error unauthenticated, with the error as its cause", async () => {
    const thrown = new RequestFailed("busy");
    const transport = createTransport({ serviceURL, getSessionToken: () => Promise.reject(thrown), verification: "off", fetch: fakeEnclave().fetch });
    closers.push(transport.close);
    const failed = await failureOf(await transport.send("/v1/items", { method: "GET" }));
    expect([failed.reason, failed.cause]).toEqual(["unauthenticated", thrown]);
  });

  it("mints for a cleanup request sent while the client closes", async () => {
    const enclave = fakeEnclave();
    enclave.tunnels.push(minted());
    const transport = transportOn(enclave);
    const cleanup = transport.send("/v1/items", { method: "DELETE", cleanup: true });
    transport.close();
    expect(isResponse(await cleanup)).toBe(true);
  });

  it("refuses to bind to a channel ID that is not base64url", async () => {
    await expect(createBrowserKeyAccess(serviceURL, assistantID).bind("request")("not base64url!")).rejects.toThrow("base64url");
  });

  it("needs a token source or an Assistant", () => {
    expect(() => createTransport({ serviceURL, verification: "off" })).toThrow(TypeError);
  });
});

describe("a client with getSessionToken and browserKey", () => {
  const getSessionToken = async () => ({ token: "wst_backend", expiresIn: 900 });

  it("sends the backend's token with a proof of its stored key on every request, and mints nothing through the channel", async () => {
    const enclave = fakeEnclave();
    const store = createMemoryKeyStore();
    const unavailable = vi.fn();
    const transport = createTransport({ serviceURL, assistantID, verification: "off", fetch: enclave.fetch, getSessionToken, browserKey: true, browserKeyStore: store, onBrowserKeyStorageUnavailable: unavailable });
    closers.push(transport.close);
    for (const path of ["/v1/items", "/v1/other"]) {
      const answer = await transport.send(path, { method: "GET" });
      expect(isResponse(answer) && answer.status).toBe(200);
    }
    expect(enclave.opened.map((request) => [request.head.path, request.head.headers.authorization])).toEqual([
      ["/v1/items", "Bearer wst_backend"],
      ["/v1/other", "Bearer wst_backend"],
    ]);
    const key = await proven(enclave, 0, "request");
    expect(key).toEqual(expect.any(String));
    expect(await proven(enclave, 1, "request")).toBe(key);
    const again = createTransport({ serviceURL, assistantID, verification: "off", fetch: enclave.fetch, getSessionToken, browserKey: true, browserKeyStore: store });
    closers.push(again.close);
    await again.send("/v1/items", { method: "GET" });
    expect(await proven(enclave, 2, "request")).toBe(key);
    expect(unavailable).not.toHaveBeenCalled();
  });

  it("proves the key of its local scope, apart from the default key", async () => {
    const enclave = fakeEnclave();
    const store = createMemoryKeyStore();
    for (const browserKeyScope of ["0xaaaa", undefined, "0xaaaa"]) {
      const transport = createTransport({ serviceURL, assistantID, verification: "off", fetch: enclave.fetch, getSessionToken, browserKey: true, browserKeyStore: store, browserKeyScope });
      closers.push(transport.close);
      await transport.send("/v1/items", { method: "GET" });
    }
    const keys = [await proven(enclave, 0, "request"), await proven(enclave, 1, "request"), await proven(enclave, 2, "request")];
    expect([keys[0] === keys[2], keys[0] === keys[1]]).toEqual([true, false]);
  });

  it("sends no proof without browserKey", async () => {
    const enclave = fakeEnclave();
    const transport = createTransport({ serviceURL, assistantID, verification: "off", fetch: enclave.fetch, getSessionToken });
    closers.push(transport.close);
    await transport.send("/v1/items", { method: "GET" });
    expect(enclave.opened[0]?.head.headers[browserKeyHeader]).toBeUndefined();
  });

  it("refuses browserKey without getSessionToken, with another value than true, or without an Assistant", () => {
    expect(() => createTransport({ serviceURL, assistantID, verification: "off", browserKey: true })).toThrow(TypeError);
    expect(() => createTransport({ serviceURL, assistantID, verification: "off", getSessionToken, browserKey: false as unknown as true })).toThrow(TypeError);
    expect(() => createTransport({ serviceURL, verification: "off", getSessionToken, browserKey: true })).toThrow(TypeError);
  });
});

