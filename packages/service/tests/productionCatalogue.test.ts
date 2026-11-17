import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadCatalogue } from "../src/catalogue.js";
import { parseConfig } from "../src/config.js";

interface VerdictPair {
  pairID: string;
  provider: string;
  model: string;
  status: string;
  rates: { inputPerMillion: number; cachedInputPerMillion: number | null; outputPerMillion: number };
  region: { name: string | null; provenance: { source: string; retrievedAt: string } };
}

interface Verdict {
  decision: string;
  defaultModel: string;
  models: { model: string; label: string; listed: boolean; pairIDs: string[] }[];
  pairs: VerdictPair[];
}

interface EvaluatedCatalogue {
  providers: { id: string; models: { id: string; capabilities: string[] }[] }[];
}

function readJSON<T>(relativePath: string): T {
  return JSON.parse(readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8")) as T;
}

const evaluationResults = "../../../evals/chat/results/catalogue-2026-11-16/";
const verdict = readJSON<Verdict>(`${evaluationResults}verdict.json`);
const evaluatedCatalogue = readJSON<EvaluatedCatalogue>(`${evaluationResults}catalogue.json`);

describe("the committed production catalogue", () => {
  const environment = { DATABASE_URL: "postgres://x", PROXY_URL: "https://proxy.example", OIDC_ISSUER: "https://clerk.example", OIDC_CLIENT_ID: "c", PROXY_REFRESH_TOKEN: "r", ROOT_KEY: "ab".repeat(32) };
  const catalogue = loadCatalogue(parseConfig(environment).modelCataloguePath);

  it("is the default configuration and lists exactly the models the evaluation verdict passed, with its default", () => {
    expect(verdict.decision).toBe("default");
    expect(catalogue.models.map((model) => model.modelID)).toEqual(verdict.models.filter((model) => model.listed).map((model) => model.model));
    expect(catalogue.defaultModel.modelID).toBe(verdict.defaultModel);
    for (const model of catalogue.models) {
      expect(model.label).toBe(verdict.models.find((entry) => entry.model === model.modelID)?.label);
    }
  });

  it("routes each model only to its evaluated, passing pairs, with their published rates and regions", () => {
    for (const model of catalogue.models) {
      const listed = verdict.models.find((entry) => entry.model === model.modelID);
      expect(model.providers.map((provider) => `${provider.providerID}:${model.modelID}`)).toEqual(listed?.pairIDs);
      for (const provider of model.providers) {
        const pair = verdict.pairs.find((entry) => entry.pairID === `${provider.providerID}:${model.modelID}`);
        expect(pair?.status).toBe("pass");
        expect(provider.rates).toEqual(pair?.rates);
        expect({ region: provider.region, source: provider.regionSource, retrievedAt: provider.regionRetrievedAt }).toEqual({
          region: pair?.region.name,
          source: pair?.region.provenance.source,
          retrievedAt: pair?.region.provenance.retrievedAt,
        });
      }
    }
  });

  it("claims image support only when every evaluated provider of the model reads images", () => {
    for (const model of catalogue.models) {
      const capabilities = model.providers.map(
        (provider) => evaluatedCatalogue.providers.find((entry) => entry.id === provider.providerID)?.models.find((entry) => entry.id === model.modelID)?.capabilities ?? [],
      );
      expect(model.images).toBe(capabilities.every((entry) => entry.includes("images")));
    }
  });
});
