import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCatalogue } from "../src/catalogue.js";
import { catalogueRoute, startCatalogueRefresh } from "../src/catalogueRefresh.js";
import type { CatalogueRefresh } from "../src/catalogueRefresh.js";
import type { LogRecord } from "../src/log.js";
import { TurnFailure } from "../src/turnFailure.js";
import { fixtureCataloguePolicy, fixtureProxyModels } from "./helpers/catalogueFixture.js";
import { serviceCredential, startFakeProxy } from "./helpers/fakeProxy.js";
import type { FakeProxy } from "./helpers/fakeProxy.js";
import { waitFor } from "./helpers/stack.js";

let fake: FakeProxy;
let refresh: CatalogueRefresh | undefined;

beforeEach(async () => {
  fake = await startFakeProxy();
});

afterEach(async () => {
  refresh?.stop();
  refresh = undefined;
  await fake.close();
});

function start(options: { attested?: () => boolean; credential?: string } = {}) {
  const catalogue = createCatalogue(fixtureCataloguePolicy);
  const logs: LogRecord[] = [];
  let changes = 0;
  const attested = options.attested ?? (() => true);
  const proxy = {
    proxyURL: fake.url,
    authorization: `Bearer ${options.credential ?? serviceCredential}`,
    assertProxyAttested: () => {
      if (!attested()) {
        throw new TurnFailure("modelUnavailable", "proxyUnattested");
      }
    },
  };
  const onChange = async () => {
    changes += 1;
  };
  refresh = startCatalogueRefresh(catalogue, { proxy, policy: fixtureCataloguePolicy, intervalMs: 50, retryMs: 20, onChange }, (record) => logs.push(record));
  return { catalogue, logs, changes: () => changes, firstRead: refresh.firstRead };
}

function outcomes(logs: LogRecord[]): string[] {
  return logs.map((record) => `${record.route} ${record.status} ${record.outcome}`);
}

describe("the catalogue refresh", () => {
  it("fills the catalogue on the first read, calls onChange once, then reads again without a change", async () => {
    const started = start();
    await started.firstRead;
    expect(started.catalogue.models.map((model) => model.modelID)).toEqual(["fake-model", "fake-other"]);
    expect(started.changes()).toBe(1);
    await waitFor(async () => fake.modelListReads.length >= 3);
    expect(started.changes()).toBe(1);
    expect(outcomes(started.logs)).toEqual([`${catalogueRoute} 200 catalogueRead`]);
  });

  it("keeps the catalogue through failed reads, retries, and calls onChange when the listed models change", async () => {
    const started = start();
    await started.firstRead;
    fake.set({ models: { status: 503, body: { error: "down" } } });
    await waitFor(async () => started.logs.length === 2);
    expect(started.catalogue.find("fake-other")).toBeDefined();
    fake.set({ models: { ...fixtureProxyModels(), data: fixtureProxyModels().data.slice(0, 1) } });
    await waitFor(async () => started.changes() === 2);
    expect(started.catalogue.models.map((model) => model.modelID)).toEqual(["fake-model"]);
    expect(outcomes(started.logs)).toEqual([`${catalogueRoute} 200 catalogueRead`, `${catalogueRoute} 503 proxyUnavailable`, `${catalogueRoute} 200 catalogueRead`]);
  });

  it("reads nothing while the attestation gate is closed, and names a refused credential or an unusable list", async () => {
    let attested = false;
    const closed = start({ attested: () => attested });
    await closed.firstRead;
    expect([fake.modelListReads.length, closed.catalogue.models, outcomes(closed.logs)]).toEqual([0, [], [`${catalogueRoute} 503 proxyUnattested`]]);
    attested = true;
    await waitFor(async () => closed.catalogue.models.length === 2);
    refresh?.stop();
    const refused = start({ credential: "wrong" });
    await refused.firstRead;
    expect(outcomes(refused.logs)).toEqual([`${catalogueRoute} 503 proxyRejected`]);
    refresh?.stop();
    fake.set({ models: { object: "list", data: [] } });
    const empty = start();
    await empty.firstRead;
    expect([empty.catalogue.models, outcomes(empty.logs)]).toEqual([[], [`${catalogueRoute} 503 catalogueInvalid`]]);
  });

  it("stops reading once stopped", async () => {
    const started = start();
    await started.firstRead;
    refresh?.stop();
    const reads = fake.modelListReads.length;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(fake.modelListReads.length).toBe(reads);
  });
});
