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
import { createKeyring } from "../src/rootKey.js";
import { databaseURL } from "./helpers/stack.js";

const pool = new pg.Pool({ connectionString: databaseURL, max: 1 });
const pair = await generateBrowserKey();
const assistantID = randomUUID();
const exhausted = { perSecond: 0.001, burst: 1 };

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await pool.end();
});

function mintRoute(issuance: BrowserTokenIssuance) {
  const app = new Hono<Environment>();
  registerBrowserSessionTokenRoute(app, createHttp(), { pool, sessionTokenKey: randomBytes(32), keyring: createKeyring(randomBytes(32)), browserTokenIssuance: issuance });
  return async (channelID: Uint8Array | undefined) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    let binding: { channelID: string } | undefined;
    if (channelID) {
      headers[browserKeyHeader] = await signProof(pair, "sessionToken", channelID, assistantID);
      binding = { channelID: toB64u(channelID) };
    }
    const response = await app.request(browserSessionTokenPath(assistantID), { method: "POST", headers, body: "{}" }, binding);
    return { status: response.status, retryAfter: response.headers.get("retry-after"), body: await response.json() };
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

  it("refuses a request that came through no channel without spending a bucket", async () => {
    const mint = mintRoute({ ...defaultBrowserTokenIssuance, perChannel: exhausted, global: exhausted });
    const costs = watchCosts();
    expect(await mint(undefined)).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
    expect([costs.verify.mock.calls.length, costs.query.mock.calls.length]).toEqual([0, 0]);
    expect((await mint(randomBytes(16))).status).toBe(404);
  });
});
