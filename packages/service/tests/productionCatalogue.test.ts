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
  latencyP95Ms: number | null;
  rates: { inputPerMillion: number; cachedInputPerMillion: number | null; outputPerMillion: number };
  region: { name: string | null; provenance: { source: string; retrievedAt: string } };
}

interface Verdict {
  baseline: string;
  decision: string;
  defaultModel: string;
  models: { model: string; label: string; listed: boolean; pairIDs: string[] }[];
  pairs: VerdictPair[];
}

interface EvaluatedCatalogue {
  providers: { id: string; models: { id: string; capabilities: string[]; contextLength: number }[] }[];
}

function readJSON<T>(relativePath: string): T {
  return JSON.parse(readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8")) as T;
}

const committed = readJSON<{ verdict: string; outputTokens: number }>("../catalogue.json");
const verdict = readJSON<Verdict>(`../../../${committed.verdict}`);
const evaluatedCatalogue = readJSON<EvaluatedCatalogue>(`../../../${committed.verdict.replace(/verdict\.json$/, "catalogue.json")}`);
const baseline = readJSON<{ settings: { maxTokens: number } }>(`../../../evals/chat/${verdict.baseline}/manifest.json`);

const retired = ["kimi-k2-6", "qwen3-8-uncensored", "qwen3-8-27b"];
const unevaluated = ["qwen4-uncensored", "qwen4-35b-a3b"];

describe("the committed production catalogue", () => {
  const environment = { DATABASE_URL: "postgres://x", PROXY_URL: "https://proxy.example", PROXY_SERVICE_CREDENTIAL: "c".repeat(32), ROOT_KEY: "ab".repeat(32) };
  const catalogue = loadCatalogue(parseConfig(environment).modelCataloguePath);
  const evaluated = catalogue.models.filter((model) => !unevaluated.includes(model.modelID));

  it("is the default configuration and lists the models the evaluation verdict passed and RedPill still serves, in its order, with deepseek-v4-1-flash as default", () => {
    expect(verdict.decision).toBe("default");
    expect(evaluated.map((model) => model.modelID)).toEqual(verdict.models.filter((model) => model.listed && !retired.includes(model.model)).map((model) => model.model));
    expect(catalogue.defaultModel.modelID).toBe("deepseek-v4-1-flash");
    for (const model of evaluated) {
      expect(model.label).toBe(verdict.models.find((entry) => entry.model === model.modelID)?.label);
    }
  });

  it("routes each model only to its evaluated, passing pairs, fastest evaluated p95 latency first, with their published rates and regions", () => {
    const latencies = new Map(verdict.pairs.map((pair) => [pair.pairID, pair.latencyP95Ms]));
    for (const model of evaluated) {
      const listed = verdict.models.find((entry) => entry.model === model.modelID);
      const pairIDs = [...(listed?.pairIDs ?? [])];
      for (const pairID of pairIDs) {
        expect(latencies.get(pairID)).toEqual(expect.any(Number));
      }
      pairIDs.sort((first, second) => (latencies.get(first) ?? 0) - (latencies.get(second) ?? 0));
      expect(model.providers.map((provider) => `${provider.providerID}:${model.modelID}`)).toEqual(pairIDs);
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

  it("names the latest verdict, answers within the evaluated output tokens and gives each model the smallest context of its providers", () => {
    expect(committed.verdict).toBe("evals/chat/results/catalogue-2026-11-19/verdict.json");
    expect(committed.outputTokens).toBe(baseline.settings.maxTokens);
    for (const model of evaluated) {
      const contexts = model.providers.map((provider) => evaluatedCatalogue.providers.find((entry) => entry.id === provider.providerID)?.models.find((entry) => entry.id === model.modelID)?.contextLength ?? 0);
      expect(model.contextTokens).toBe(Math.min(...contexts));
    }
  });

  it("answers within the evaluated output tokens on every model but Kimi K3.1 Pro, which always reasons and gets 16,384", () => {
    const budgets = Object.fromEntries(catalogue.models.map((model) => [model.modelID, baseline.settings.maxTokens]));
    expect(Object.fromEntries(catalogue.models.map((model) => [model.modelID, model.outputTokens]))).toEqual({ ...budgets, "kimi-k3-1-pro": 16_384 });
    const measured = readFileSync(fileURLToPath(new URL("../../../evals/chat/results/output-budget-2026-12-16/attempts.jsonl", import.meta.url)), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { budget: number; outcome: string })
      .filter((attempt) => attempt.budget === 16_384);
    expect([measured.length, measured.filter((attempt) => attempt.outcome !== "completed").length]).toEqual([8, 0]);
  });

  it("lists the Qwen4 models, which have no evaluation, on RedPill alone with its published context and rates", () => {
    const listed = catalogue.models.filter((model) => unevaluated.includes(model.modelID));
    expect(listed.map((model) => [model.modelID, model.label])).toEqual([
      ["qwen4-uncensored", "QWEN4 Uncensored"],
      ["qwen4-35b-a3b", "QWEN4 35B A3B"],
    ]);
    for (const model of listed) {
      expect(model).toMatchObject({ images: true, contextTokens: 1_048_576, providers: [{ providerID: "redpill", rates: { inputPerMillion: 0.06, cachedInputPerMillion: 0.003, outputPerMillion: 0.36 } }] });
      expect(model.providers).toHaveLength(1);
    }
  });

  it("claims image support only when every evaluated provider of the model reads images", () => {
    for (const model of evaluated) {
      const capabilities = model.providers.map(
        (provider) => evaluatedCatalogue.providers.find((entry) => entry.id === provider.providerID)?.models.find((entry) => entry.id === model.modelID)?.capabilities ?? [],
      );
      expect(model.images).toBe(capabilities.every((entry) => entry.includes("images")));
    }
  });
});
