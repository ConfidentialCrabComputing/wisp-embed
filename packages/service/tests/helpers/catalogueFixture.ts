import { readFileSync } from "node:fs";
import { catalogueModelsFrom, createCatalogue } from "../../src/catalogue.js";
import type { CataloguePolicy, LiveCatalogue } from "../../src/catalogue.js";

export interface ProxyModels {
  object: string;
  data: Record<string, unknown>[];
}

export const fixtureCataloguePolicy: CataloguePolicy = { defaultModelID: "fake-model", outputTokens: 4096, outputTokensByModel: {} };

export function fixtureProxyModels(): ProxyModels {
  return JSON.parse(readFileSync(new URL("../fixtures/proxyModels.json", import.meta.url), "utf8")) as ProxyModels;
}

export function proxyModelsWith(change: (model: Record<string, unknown>) => Record<string, unknown> | undefined): ProxyModels {
  const fixture = fixtureProxyModels();
  return { ...fixture, data: fixture.data.map(change).filter((model) => model !== undefined) };
}

export function fixtureCatalogue(policy: CataloguePolicy = fixtureCataloguePolicy, models: ProxyModels = fixtureProxyModels()): LiveCatalogue {
  return createCatalogue(policy, catalogueModelsFrom(models, policy));
}
