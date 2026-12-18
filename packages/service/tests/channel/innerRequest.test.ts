import { defaultOrganizationRequestAttempts } from "../../src/organizationRequests.js";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { unusedRealtime } from "../helpers/routes.js";
import { createApp } from "../../src/app.js";
import { loadCatalogue } from "../../src/catalogue.js";
import { createPool, requestPoolOptions } from "../../src/database.js";
import { createKeyring } from "../../src/rootKey.js";
import { startHarness } from "../helpers/channelHarness.js";
import type { Harness } from "../helpers/channelHarness.js";
import { exchange, openChannel } from "../helpers/fakeEnclave.js";
import type { PostOptions, TestChannel } from "../helpers/fakeEnclave.js";
import { defaultBrowserTokenIssuance } from "../../src/issuanceGate.js";

const cataloguePath = fileURLToPath(new URL("../fixtures/catalogue.json", import.meta.url));

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function innerOrigin(channel: TestChannel, counter: number, sealed: Record<string, string>, options: PostOptions): Promise<string | undefined> {
  const reply = await exchange(channel, counter, { method: "GET", path: "/echo/origin", headers: sealed }, undefined, options);
  return (JSON.parse(reply.text) as { headers: Record<string, string> }).headers.origin;
}

describe("the inner request", () => {
  it("carries the outer Origin and never a sealed one", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const allowed = "https://allowed.example";
    const cases: [Record<string, string>, PostOptions, string | undefined][] = [
      [{ origin: allowed }, { origin: "https://foreign.example" }, "https://foreign.example"],
      [{ origin: allowed }, {}, undefined],
      [{}, {}, undefined],
      [{}, { origin: allowed }, allowed],
      [{ origin: allowed }, { origin: "null" }, "null"],
      [{ origin: "null" }, {}, undefined],
      [{ origin: allowed }, { origin: "HTTPS://ALLOWED.EXAMPLE" }, "HTTPS://ALLOWED.EXAMPLE"],
    ];
    for (const [index, [sealed, options, expected]] of cases.entries()) {
      expect([sealed, options, await innerOrigin(channel, index, sealed, options)]).toEqual([sealed, options, expected]);
    }
  });

  it("refuses a sealed Origin whatever its case, since header names are lower-case", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    for (const name of ["Origin", "ORIGIN", "oRiGiN"]) {
      await expect(exchange(channel, 0, { method: "GET", path: "/echo/origin", headers: { [name]: "https://allowed.example" } }, undefined, { origin: "https://foreign.example" })).rejects.toThrow(
        "The tunnel answered 400",
      );
    }
    expect(harness.controls.calls).toEqual([]);
  });

  it("gives GET and HEAD no body, and seals bodyless answers with FIN", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const get = await exchange(channel, 0, { method: "GET", path: "/echo/read", headers: {} });
    expect((JSON.parse(get.text) as { body: string; headers: Record<string, string> }).body).toBe("");
    const head = await exchange(channel, 1, { method: "HEAD", path: "/echo/read", headers: {} });
    expect([head.head.status, head.body.length, head.fin, head.frames.length]).toEqual([200, 0, true, 1]);
    const deleted = await exchange(channel, 2, { method: "DELETE", path: "/nothing", headers: {} });
    expect([deleted.head.status, deleted.body.length, deleted.fin, deleted.frames.length]).toEqual([204, 0, true, 1]);
    expect(harness.controls.calls.map((call) => call.method)).toEqual(["GET", "HEAD", "DELETE"]);
  });

  it("states the real body length to the router whatever length was sealed", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const reply = await exchange(channel, 0, { method: "PUT", path: "/echo/length", headers: { "content-length": "2" } }, new TextEncoder().encode("twelve bytes"));
    const echoed = JSON.parse(reply.text) as { body: string; headers: Record<string, string> };
    expect([echoed.headers["content-length"], echoed.body]).toEqual(["12", "twelve bytes"]);
  });

  it("works with the service's own router, whose answers stay sealed", async () => {
    const pool = createPool("postgres://nobody:nothing@127.0.0.1:1/none", requestPoolOptions);
    const app = createApp({
      pool,
      verifierKey: randomBytes(32),
      sessionTokenKey: randomBytes(32),
      keyring: createKeyring(randomBytes(32)),
      enrollmentBindingKey: randomBytes(32),
      browserTokenIssuance: defaultBrowserTokenIssuance,
      operatorToken: undefined,
      catalogue: loadCatalogue(cataloguePath),
      proxy: { proxyURL: "http://127.0.0.1:1", stallTimeoutMs: 1000, authorization: "unused", cacheKeySecret: randomBytes(32), assertProxyAttested: () => undefined },
      turnMaxMs: 1000,
      knowledgeIndexer: { enqueue: () => undefined },
      knowledgeRetriever: { retrieve: async () => [] },
      transcription: { modelID: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3", timeoutMs: 1000 },
      memberAuth: undefined,
      passkeys: undefined,
      organizationRequestAttempts: defaultOrganizationRequestAttempts,
      log: () => undefined,
      realtime: unusedRealtime(),
    });
    harness = await startHarness({ inner: app });
    try {
      const channel = await openChannel(harness.url);
      const missing = await exchange(channel, 0, { method: "GET", path: "/v1/nowhere", headers: {} });
      expect([missing.head.status, JSON.parse(missing.text)]).toEqual([404, { error: "routeNotFound" }]);
      const capabilities = await exchange(channel, 1, { method: "GET", path: "/v1/assistants/00000000-0000-4000-8000-000000000000/capabilities", headers: { authorization: "Bearer nothing" } });
      expect([capabilities.head.status, JSON.parse(capabilities.text)]).toEqual([401, { error: "unauthenticated" }]);
      const direct = await fetch(`${harness.url}/v1/nowhere`);
      expect(direct.status).toBe(404);
      expect(await direct.text()).toBe("");
    } finally {
      await pool.end();
    }
  });
});
