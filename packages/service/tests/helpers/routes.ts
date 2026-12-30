import { defaultOrganizationRequestAttempts } from "../../src/organizationRequests.js";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { createApp } from "../../src/app.js";
import { loadCatalogue } from "../../src/catalogue.js";
import { createRealtimeDictations } from "../../src/realtimeDictations.js";
import type { RealtimeDictations } from "../../src/realtimeDictations.js";
import { createRealtimeMemory } from "../../src/realtimeMemory.js";
import { createKeyring } from "../../src/rootKey.js";
import { operatorToken } from "./api.js";
import { fixtureCataloguePath } from "./stack.js";
import { defaultBrowserTokenIssuance } from "../../src/issuanceGate.js";

export function unusedRealtime(): RealtimeDictations {
  return createRealtimeDictations({
    proxy: { proxyURL: "http://127.0.0.1:1", stallTimeoutMs: 1, authorization: "", cacheKeySecret: randomBytes(32), assertProxyAttested: () => undefined, liveStreamTrusted: () => true },
    model: { modelID: "m", provider: "p", upstreamModel: "u" },
    ledger: { run: () => Promise.reject(new Error("no ledger")), close: () => Promise.resolve() },
    corrections: { correct: () => Promise.resolve() },
    memory: (onEvict) => createRealtimeMemory(0, onEvict),
    takeStart: () => undefined,
    takePublicStart: () => undefined,
    takePublicClip: () => undefined,
  });
}

export async function routeInventory(): Promise<string[]> {
  const pool = new pg.Pool();
  const proxy = { proxyURL: "http://127.0.0.1:1", stallTimeoutMs: 1, authorization: "", cacheKeySecret: randomBytes(32), assertProxyAttested: () => undefined };
  const app = createApp({
    pool,
    verifierKey: randomBytes(32),
    operatorToken,
    sessionTokenKey: randomBytes(32),
    keyring: createKeyring(randomBytes(32)),
    enrollmentBindingKey: randomBytes(32),
    browserTokenIssuance: defaultBrowserTokenIssuance,
    catalogue: loadCatalogue(fixtureCataloguePath),
    proxy,
    turnMaxMs: 1000,
    knowledgeIndexer: { enqueue: () => undefined },
    knowledgeRetriever: { retrieve: async () => [] },
    transcription: { modelID: "m", provider: "p", upstreamModel: "u", timeoutMs: 1000 },
    memberAuth: undefined,
    passkeys: undefined,
    organizationRequestAttempts: defaultOrganizationRequestAttempts,
    log: () => undefined,
    realtime: unusedRealtime(),
  });
  await pool.end();
  return [...new Set(app.routes.filter((route) => route.method !== "ALL").map((route) => `${route.method} ${route.path}`))];
}
