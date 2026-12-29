import { randomBytes, randomUUID } from "node:crypto";
import { browserKeyHeader, browserSessionTokenPath, generateBrowserKey, signProof } from "@usewisp/embed-protocol/browserKey";
import { toB64u } from "@usewisp/embed-protocol/channelBytes";
import { Hono } from "hono";
import pg from "pg";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { registerBrowserSessionTokenRoute } from "../src/browserSessionTokenRoute.js";
import { createHttp } from "../src/http.js";
import type { Environment } from "../src/http.js";
import { defaultBrowserTokenIssuance } from "../src/issuanceGate.js";
import type { BrowserTokenIssuance } from "../src/issuanceGate.js";
import { createMintRefusals } from "../src/mintRefusals.js";
import { createKeyring } from "../src/rootKey.js";
import { databaseURL } from "./helpers/stack.js";

const pool = new pg.Pool({ connectionString: databaseURL, max: 1 });
const pair = await generateBrowserKey();
const exhausted = { perSecond: 0.001, burst: 1 };

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await pool.end();
});

function mintRoute(issuance: BrowserTokenIssuance) {
  const app = new Hono<Environment>();
  registerBrowserSessionTokenRoute(app, createHttp(), { pool, sessionTokenKey: randomBytes(32), keyring: createKeyring(randomBytes(32)), browserTokenIssuance: issuance, mintRefusals: createMintRefusals() });
  return async (channelID: Uint8Array | undefined, assistantID = randomUUID()) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    let binding: { channelID: string } | undefined;
    if (channelID) {
      headers[browserKeyHeader] = await signProof(pair, "sessionToken", channelID, assistantID);
      binding = { channelID: toB64u(channelID) };
    }
    const response = await app.request(browserSessionTokenPath(assistantID), { method: "POST", headers, body: "{}" }, binding);
    let body: unknown = await response.text();
    if (response.headers.get("content-type")?.includes("json")) {
      body = JSON.parse(String(body));
    }
    return { status: response.status, retryAfter: response.headers.get("retry-after"), body };
  };
}

function watchCosts() {
  return { verify: vi.spyOn(crypto.subtle, "verify"), query: vi.spyOn(pool, "query") };
}

describe("the public mint route", () => {
  it("refuses a busy channel before it verifies the proof or reads the database, and serves another channel", async () => {
    const mint = mintRoute({ ...defaultBrowserTokenIssuance, perChannel: exhausted });
    const [busy, other] = [randomBytes(16), randomBytes(16)];
    const costs = watchCosts();
    expect(await mint(busy)).toMatchObject({ status: 404, body: { error: "assistantNotFound" } });
    expect([costs.verify.mock.calls.length, costs.query.mock.calls.length]).toEqual([1, 1]);
    expect(await mint(busy)).toEqual({ status: 429, retryAfter: "1000", body: { error: "sessionTokensBusy" } });
    expect([costs.verify.mock.calls.length, costs.query.mock.calls.length]).toEqual([1, 1]);
    expect(await mint(other)).toMatchObject({ status: 404 });
  });

  it("refuses every channel once the route is busy, before it verifies the proof or reads the database", async () => {
    const mint = mintRoute({ ...defaultBrowserTokenIssuance, global: exhausted });
    expect((await mint(randomBytes(16))).status).toBe(404);
    const costs = watchCosts();
    expect(await mint(randomBytes(16))).toEqual({ status: 429, retryAfter: "1000", body: { error: "sessionTokensBusy" } });
    expect([costs.verify.mock.calls.length, costs.query.mock.calls.length]).toEqual([0, 0]);
  });

  it("gives the channel its token back when the route refuses, so the channel is not throttled after the route refills", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const mint = mintRoute({ ...defaultBrowserTokenIssuance, perChannel: { perSecond: 0.001, burst: 2 }, global: { perSecond: 1, burst: 1 } });
    const channel = randomBytes(16);
    expect((await mint(randomBytes(16))).status).toBe(404);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await mint(channel)).status).toBe(429);
    }
    now = 1_000;
    expect([(await mint(channel)).status, (await mint(channel)).status]).toEqual([404, 429]);
  });

  it("answers an Assistant it found missing within the last minute before the buckets, the proof and the database", async () => {
    const mint = mintRoute({ ...defaultBrowserTokenIssuance, perChannel: exhausted, global: exhausted });
    const assistantID = randomUUID();
    expect((await mint(randomBytes(16), assistantID)).status).toBe(404);
    const costs = watchCosts();
    expect(await mint(randomBytes(16), assistantID)).toEqual({ status: 404, retryAfter: null, body: { error: "assistantNotFound" } });
    expect([costs.verify.mock.calls.length, costs.query.mock.calls.length]).toEqual([0, 0]);
  });

  it("does not remember a read that failed", async () => {
    const mint = mintRoute(defaultBrowserTokenIssuance);
    const assistantID = randomUUID();
    const query = vi.spyOn(pool, "query").mockRejectedValueOnce(new Error("connection lost"));
    expect((await mint(randomBytes(16), assistantID)).status).toBe(500);
    expect((await mint(randomBytes(16), assistantID)).status).toBe(404);
    expect(query.mock.calls.length).toBe(2);
  });

  it("refuses a request that came through no channel without spending a bucket", async () => {
    const mint = mintRoute({ ...defaultBrowserTokenIssuance, perChannel: exhausted, global: exhausted });
    const costs = watchCosts();
    expect(await mint(undefined)).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
    expect([costs.verify.mock.calls.length, costs.query.mock.calls.length]).toEqual([0, 0]);
    expect((await mint(randomBytes(16))).status).toBe(404);
  });
});
