import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { productionCataloguePolicy } from "../src/catalogue.js";

interface Verdict {
  models: { model: string; listed: boolean; pairIDs: string[]; excludedPairIDs: string[] }[];
  pairs: { pairID: string; status: string }[];
}

const verdictPath = "../../../evals/chat/results/catalogue-2026-11-19/verdict.json";
const verdict = JSON.parse(readFileSync(fileURLToPath(new URL(verdictPath, import.meta.url)), "utf8")) as Verdict;

describe("the production catalogue policy", () => {
  it("defaults to a model the chat evaluation listed and passed on every one of its providers, with no provider excluded", () => {
    const model = verdict.models.find((entry) => entry.model === productionCataloguePolicy.defaultModelID);
    expect(model?.listed).toBe(true);
    expect(model?.pairIDs.length).toBeGreaterThan(0);
    const statuses = model?.pairIDs.map((pairID) => verdict.pairs.find((pair) => pair.pairID === pairID)?.status);
    expect(statuses?.every((status) => status === "pass")).toBe(true);
    expect(model?.excludedPairIDs).toEqual([]);
  });

  it("raises the output budget only for kimi-k3-1-pro, to 16,384", () => {
    expect(productionCataloguePolicy.outputTokens).toBe(8192);
    expect(productionCataloguePolicy.outputTokensByModel).toEqual({ "kimi-k3-1-pro": 16_384 });
  });
});
