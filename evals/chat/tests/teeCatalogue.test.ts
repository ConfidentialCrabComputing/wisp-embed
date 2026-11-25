import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { baselineArguments, baselineProblem } from "../src/catalogueCommand.js";
import { readRun } from "../src/results.js";
import { basketUsage, cacheAwareCost, catalogueHash, cataloguePairs, pairDirectory, parseCatalogue, pinnedModel } from "../src/teeCatalogue.js";
import { testEnvelope } from "./helpers/requests.js";

const fixture = readFileSync(path.join(import.meta.dirname, "fixtures", "tee-providers-compose.json"), "utf8");
const recorded = readRun(path.join(import.meta.dirname, "..", "results", "baseline-claude-haiku-5-5"));
const baseline = { ...recorded, manifest: { ...recorded.manifest, envelope: testEnvelope } };
const harness = { datasetHash: baseline.manifest.datasetHash, graderHash: baseline.manifest.graderHash, promptHashes: baseline.manifest.promptHashes, envelope: testEnvelope };

describe("cataloguePairs", () => {
  it("finds every image-reading pair of the deployed topology", () => {
    const pairs = cataloguePairs(parseCatalogue(fixture));
    expect(pairs.filter((pair) => pair.imageCapable).map((pair) => pair.pairID)).toEqual([
      "redpill:deepseek-v4-1-flash",
      "redpill:glm-5-3-flash",
      "redpill:kimi-k2-6",
      "redpill:qwen3-8-27b",
      "redpill:qwen3-8-uncensored",
      "tinfoil:deepseek-v4-1-flash",
      "nearai:glm-5-3-flash",
      "nearai:qwen3-8-27b",
    ]);
    expect(pairs.find((pair) => pair.pairID === "redpill:deepseek-v4-1-flash")).toEqual({
      pairID: "redpill:deepseek-v4-1-flash",
      provider: "redpill",
      model: "deepseek-v4-1-flash",
      imageCapable: true,
      rates: { inputPerMillion: 0.75, cachedInputPerMillion: 0.15, outputPerMillion: 1.6 },
    });
    expect(pairs.find((pair) => pair.pairID === "redpill:qwen3-8-uncensored")?.rates?.cachedInputPerMillion).toBeNull();
    expect(pairs.find((pair) => pair.pairID === "redpill:glm-5-3")?.imageCapable).toBe(false);
  });

  it("drops API keys, defaults capabilities to text and keeps unpriced models unpriced", () => {
    const text = JSON.stringify([{ id: "p", name: "P", baseUrl: "https://p.example", apiKey: "sk-secret", models: [{ id: "a" }, { id: "b", capabilities: ["images"] }] }]);
    const providers = parseCatalogue(text);
    expect(JSON.stringify(providers)).not.toContain("sk-secret");
    expect(cataloguePairs(providers)).toEqual([
      { pairID: "p:a", provider: "p", model: "a", imageCapable: false, rates: null },
      { pairID: "p:b", provider: "p", model: "b", imageCapable: true, rates: null },
    ]);
    expect(catalogueHash(providers)).toMatch(/^[0-9a-f]{64}$/);
    expect(catalogueHash(providers)).not.toBe(catalogueHash(parseCatalogue(fixture)));
  });

  it("rejects malformed catalogues", () => {
    expect(() => parseCatalogue("[]")).toThrow();
    for (const [provider, model] of [["../p", "a"], ["p", "a/b"], ["p", ".."], ["p", "a b"]]) {
      expect(() => parseCatalogue(JSON.stringify([{ id: provider, name: "P", baseUrl: "https://p.example", models: [{ id: model }] }]))).toThrow();
    }
    expect(() => parseCatalogue(JSON.stringify([{ id: "p", name: "P", baseUrl: "https://p.example", models: [{ id: "a", inputCostPerMillion: -1 }] }]))).toThrow();
  });

  it("pins pairs and names their directories safely", () => {
    expect(pinnedModel({ provider: "nearai", model: "qwen3-8-27b" })).toBe("nearai:fixed:qwen3-8-27b");
    expect(pairDirectory("/runs", { provider: "nearai", model: "qwen3-8-27b" })).toBe(path.join("/runs", "pairs", "nearai", "qwen3-8-27b"));
  });
});

describe("costs", () => {
  it("bills cached input at the cached rate, or the input rate when the catalogue has none", () => {
    const usage = { inputTokens: 1_000_000, cachedInputTokens: 400_000, outputTokens: 100_000 };
    expect(cacheAwareCost(usage, { inputPerMillion: 1, cachedInputPerMillion: 0.5, outputPerMillion: 2 })).toBeCloseTo(0.6 + 0.2 + 0.2);
    expect(cacheAwareCost(usage, { inputPerMillion: 1, cachedInputPerMillion: null, outputPerMillion: 2 })).toBeCloseTo(1.2);
    expect(cacheAwareCost({ inputTokens: 10, cachedInputTokens: 20, outputTokens: 0 }, { inputPerMillion: 1, cachedInputPerMillion: 0.5, outputPerMillion: 2 })).toBeCloseTo(0.00001);
  });

  it("builds the ranking basket from the baseline's average tokens per attempt, half of the input cached", () => {
    const usage = basketUsage(baseline);
    const attempts = baseline.summary.scoredAttempts + baseline.summary.errorAttempts;
    expect(usage.inputTokens).toBeCloseTo(baseline.summary.modelUsage.inputTokens / attempts);
    expect(usage.cachedInputTokens).toBeCloseTo(usage.inputTokens / 2);
    expect(usage.outputTokens).toBeCloseTo(baseline.summary.modelUsage.outputTokens / attempts);
  });
});

describe("baseline handling", () => {
  it("copies every comparability setting from the baseline manifest", () => {
    const argv = baselineArguments(baseline.manifest);
    expect(argv).toEqual(expect.arrayContaining(["--reps", "3", "--max-tokens", "8192", "--max-tool-rounds", "8", "--concurrency", "4", "--case-timeout-ms", "300000", "--judge", "claude-opus-5-5", "--judge-effort", "medium"]));
    expect(argv).not.toContain("--case");
    expect(baselineArguments(baseline.manifest, "2").join(" ")).toContain("--concurrency 2 --case-timeout-ms 300000 --stop-after-errors 2");
    expect(baselineArguments({ ...baseline.manifest, caseFilter: "revenue", judge: null }).slice(-4)).toEqual(["--case", "revenue", "--judge", "off"]);
    const priced = baselineArguments({ ...baseline.manifest, prices: { judge: { inputPerMillion: 5, outputPerMillion: 25 } } });
    expect(priced.slice(-4)).toEqual(["--judge-input-price", "5", "--judge-output-price", "25"]);
  });

  it("accepts only a complete, fully graded baseline over the whole data set", () => {
    expect(baselineProblem(baseline, harness)).toBeNull();
    expect(baselineProblem(baseline, { ...harness, graderHash: "other" })).toBe("the baseline was made with another data set, grader or prompts");
    expect(baselineProblem(baseline, { ...harness, promptHashes: {} })).toBe("the baseline was made with another data set, grader or prompts");
    expect(baselineProblem(baseline, { ...harness, envelope: { ...testEnvelope, hash: "other" } })).toBe("the baseline was made with another request envelope");
    expect(baselineProblem(recorded, harness)).toBe("the baseline was made with another request envelope");
    const notTicket07 = "the baseline was not run as ticket 07's: claude-haiku-5-5, 3 repetitions, adaptive thinking at medium effort, the service's output tokens and its tool round limit";
    for (const settings of [{ maxTokens: 4096 }, { maxToolRounds: 4 }, { effort: "high" as const }, { thinking: undefined }]) {
      expect(baselineProblem({ ...baseline, manifest: { ...baseline.manifest, settings: { ...baseline.manifest.settings, ...settings } } }, harness)).toBe(notTicket07);
    }
    expect(baselineProblem({ ...baseline, manifest: { ...baseline.manifest, model: "claude-sonnet-5-5" } }, harness)).toBe(notTicket07);
    expect(baselineProblem({ ...baseline, manifest: { ...baseline.manifest, caseFilter: "revenue" } }, harness)).toBe("the baseline does not cover the whole data set");
    expect(baselineProblem({ ...baseline, manifest: { ...baseline.manifest, caseIDs: baseline.manifest.caseIDs.slice(1) } }, harness)).toBe("the baseline does not cover the whole data set");
    expect(baselineProblem({ ...baseline, summary: { ...baseline.summary, injectionsExercised: 0 } }, harness)).toBe("the baseline did not read the injected data in every injection attempt");
    expect(baselineProblem({ ...baseline, summary: { ...baseline.summary, errorAttempts: 1 } }, harness)).toBe("the baseline is incomplete");
    const ungraded = structuredClone(baseline);
    ungraded.summary.dimensions.noFalseClaim.mean = null;
    expect(baselineProblem(ungraded, harness)).toBe("the baseline has no grades for noFalseClaim");
  });
});
