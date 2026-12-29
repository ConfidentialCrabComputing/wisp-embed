import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadCatalogue } from "../src/catalogue.js";
import { transcribe } from "../src/transcription.js";
import type { CatalogueModel } from "../src/catalogue.js";
import { streamModel } from "../src/modelStream.js";
import type { ProxySettings } from "../src/modelStream.js";
import { TurnFailure } from "../src/turnFailure.js";
import { createMeter } from "../src/usageMeter.js";
import { serviceCredential, startFakeProxy } from "./helpers/fakeProxy.js";
import type { FakeProxy } from "./helpers/fakeProxy.js";

const catalogue = loadCatalogue(fileURLToPath(new URL("./fixtures/catalogue.json", import.meta.url)));
const request = { messages: [{ role: "user" as const, content: "Hi" }], tools: [], toolsDisabled: false };

let fake: FakeProxy;

function model(): CatalogueModel {
  const found = catalogue.models.find((candidate) => candidate.providers.length === 2);
  if (!found) {
    throw new Error("the fixture catalogue has no model with two providers");
  }
  return found;
}

function proxy(assertProxyAttested: () => void): ProxySettings {
  return { proxyURL: fake.url, stallTimeoutMs: 5_000, authorization: `Bearer ${serviceCredential}`, cacheKeySecret: randomBytes(32), assertProxyAttested };
}

function refuseWhen(closed: () => boolean): () => void {
  return () => {
    if (closed()) {
      throw new TurnFailure("modelUnavailable", "proxyUnattested");
    }
  };
}

async function drain(settings: ProxySettings): Promise<unknown> {
  try {
    for await (const delta of streamModel({ proxy: settings, model: model(), assistantID: "assistant", clerkOrganizationID: undefined }, request, AbortSignal.timeout(10_000), createMeter())) {
      void delta;
    }
    return "completed";
  } catch (error) {
    return error;
  }
}

function chatModels(): string[] {
  return fake.requests.filter((recorded) => recorded.path === "/v1/chat/completions").map((recorded) => (JSON.parse(recorded.body) as { model: string }).model);
}

describe("the attestation gate before each proxy POST", () => {
  beforeEach(async () => {
    fake = await startFakeProxy();
  });

  afterEach(async () => {
    await fake.close();
  });

  it("sends no POST once the Turn's deadline has passed", async () => {
    const failure = await (async () => {
      try {
        for await (const delta of streamModel({ proxy: proxy(() => undefined), model: model(), assistantID: "assistant", clerkOrganizationID: undefined }, request, AbortSignal.abort(), createMeter())) {
          void delta;
        }
        return "completed";
      } catch (error) {
        return error;
      }
    })();
    expect(failure).toBeInstanceOf(TurnFailure);
    expect(chatModels()).toHaveLength(0);
  });

  it("lets a call through while the gate is open", async () => {
    expect(await drain(proxy(() => undefined))).toBe("completed");
    expect(chatModels()).toHaveLength(1);
  });

  it("refuses the fallback POST when the gate closes after the first provider's 5xx, as proxyUnattested and not proxyUnreachable", async () => {
    fake.set({ failingProviders: ["fake-a"] });
    let asked = 0;
    expect(await drain(proxy(refuseWhen(() => (asked += 1) > 1)))).toMatchObject({ reason: "modelUnavailable", outcome: "proxyUnattested" });
    expect(chatModels()).toEqual([`fake-a:fixed:${model().modelID}`]);
  });

  it("tells a clip that was not sent, or that wisp-proxy refused, from one the provider may have billed", async () => {
    const settings = { modelID: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3", timeoutMs: 5_000 };
    const clip = { mediaType: "audio/webm" as const, bytes: new Uint8Array(8) };
    const signal = AbortSignal.timeout(10_000);
    expect(await transcribe(proxy(refuseWhen(() => true)), settings, clip, signal, undefined)).toEqual({ kind: "unbilled" });
    expect(await transcribe(proxy(() => undefined), settings, clip, AbortSignal.abort(), undefined)).toEqual({ kind: "unbilled" });
    expect(fake.transcriptions).toHaveLength(0);
    fake.set({ transcriber: () => ({ status: 403, body: { error: "quota_exceeded" } }) });
    expect(await transcribe(proxy(() => undefined), settings, clip, signal, undefined)).toEqual({ kind: "unbilled" });
    fake.set({ transcriber: () => ({ status: 504, body: { error: "upstream_timeout" } }) });
    expect(await transcribe(proxy(() => undefined), settings, clip, signal, undefined)).toEqual({ kind: "unavailable" });
    fake.set({ transcriber: () => ({ status: 200, body: { unreadable: true } }) });
    expect(await transcribe(proxy(() => undefined), settings, clip, signal, undefined)).toEqual({ kind: "unavailable" });
  });

  it("keeps a refusal unbilled when its body never ends, and an error the provider may have billed unavailable", async () => {
    let status = 403;
    const stalling = createServer((_request, response) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.write("{");
    });
    await new Promise<void>((resolve) => stalling.listen(0, "127.0.0.1", resolve));
    const { port } = stalling.address() as AddressInfo;
    const settings = { modelID: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3", timeoutMs: 2_000 };
    const clip = { mediaType: "audio/webm" as const, bytes: new Uint8Array(8) };
    const stalled = { ...proxy(() => undefined), proxyURL: `http://127.0.0.1:${port}` };
    try {
      expect(await transcribe(stalled, settings, clip, AbortSignal.timeout(10_000), undefined)).toEqual({ kind: "unbilled" });
      status = 502;
      expect(await transcribe(stalled, settings, clip, AbortSignal.timeout(10_000), undefined)).toEqual({ kind: "unavailable" });
    } finally {
      stalling.closeAllConnections();
      stalling.close();
    }
  });
});
