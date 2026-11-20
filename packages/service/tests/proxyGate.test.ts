import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadCatalogue } from "../src/catalogue.js";
import type { CatalogueModel } from "../src/catalogue.js";
import { streamModel } from "../src/modelStream.js";
import type { ProxySettings } from "../src/modelStream.js";
import { createProxyAuth } from "../src/proxyAuth.js";
import { TurnFailure } from "../src/turnFailure.js";
import { createMeter } from "../src/usageMeter.js";
import { clientID, startFakeProxy } from "./helpers/fakeProxy.js";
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

function bearer(): () => Promise<string> {
  return createProxyAuth({ issuer: fake.url, clientID, refreshToken: fake.initialRefreshToken }).bearer;
}

function proxy(assertProxyAttested: () => void, tokenSource = bearer()): ProxySettings {
  return { proxyURL: fake.url, stallTimeoutMs: 5_000, bearer: tokenSource, assertProxyAttested };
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
    for await (const delta of streamModel({ proxy: settings, model: model() }, request, AbortSignal.timeout(10_000), createMeter())) {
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
        for await (const delta of streamModel({ proxy: proxy(() => undefined), model: model() }, request, AbortSignal.abort(), createMeter())) {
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

  it("refuses the POST when the gate closes during a slow token grant, as proxyUnattested", async () => {
    let closed = false;
    const grant = bearer();
    const slowBearer = async () => {
      const token = await grant();
      closed = true;
      return token;
    };
    expect(await drain(proxy(refuseWhen(() => closed), slowBearer))).toMatchObject({ reason: "modelUnavailable", outcome: "proxyUnattested" });
    expect(chatModels()).toEqual([]);
  });

  it("refuses the fallback POST when the gate closes after the first provider's 5xx, as proxyUnattested and not proxyUnreachable", async () => {
    fake.set({ failingProviders: ["fake-a"] });
    let asked = 0;
    expect(await drain(proxy(refuseWhen(() => (asked += 1) > 1)))).toMatchObject({ reason: "modelUnavailable", outcome: "proxyUnattested" });
    expect(chatModels()).toEqual([`fake-a:fixed:${model().modelID}`]);
  });
});
