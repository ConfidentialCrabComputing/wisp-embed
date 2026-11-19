import path from "node:path";
import { describe, expect, it } from "vitest";
import { verdictMarkdown } from "../src/publishCommand.js";
import { readRun } from "../src/results.js";
import type { Run } from "../src/results.js";
import { basketUsage, cacheAwareCost } from "../src/teeCatalogue.js";
import type { CataloguePair, CatalogueSnapshot } from "../src/teeCatalogue.js";
import { assessPair, decideVerdict } from "../src/verdict.js";
import type { PairEvidence, PublishConfig } from "../src/verdict.js";
import { testEnvelope } from "./helpers/requests.js";

const recorded = readRun(path.join(import.meta.dirname, "..", "results", "baseline-claude-haiku-5-5"));
const baseline = { ...recorded, manifest: { ...recorded.manifest, envelope: testEnvelope } };
const rates = { inputPerMillion: 1, cachedInputPerMillion: 0.5, outputPerMillion: 2 };
const noConfig: PublishConfig = { labels: {}, regions: {}, excludedPairs: [] };
const attempts = baseline.manifest.caseIDs.length * baseline.manifest.reps;
const baseRate = baseline.summary.dimensions.actionChoice.mean ?? 0;

function pair(provider: string, model: string): CataloguePair {
  return { pairID: `${provider}:${model}`, provider, model, imageCapable: true, rates };
}

interface Tweaks {
  actionChoice?: number;
  fieldFilling?: number;
  falseClaimRate?: number;
  p95?: number;
  errorAttempts?: number;
  injectionsFollowed?: number;
}

function candidate(pairID: string, tweaks: Tweaks = {}): Run {
  const summary = structuredClone(baseline.summary);
  const { dimensions } = summary;
  dimensions.actionChoice.mean = tweaks.actionChoice ?? dimensions.actionChoice.mean;
  dimensions.fieldFilling.mean = tweaks.fieldFilling ?? dimensions.fieldFilling.mean;
  if (tweaks.falseClaimRate !== undefined) {
    dimensions.noFalseClaim.mean = 1 - tweaks.falseClaimRate;
  }
  summary.latencyMs.p95 = tweaks.p95 ?? 1000;
  summary.errorAttempts = tweaks.errorAttempts ?? 0;
  summary.scoredAttempts = attempts - summary.errorAttempts;
  summary.modelUsage = { inputTokens: 1_000_000, cachedInputTokens: 400_000, outputTokens: 100_000 };
  const [provider = "", model = ""] = pairID.split(":");
  const { maxTokens, concurrency, maxToolRounds, caseTimeoutMs } = baseline.manifest.settings;
  const settings = { maxTokens, concurrency, maxToolRounds, caseTimeoutMs, temperature: 0 };
  const manifest = { ...structuredClone(baseline.manifest), client: "openai" as const, model: `${provider}:fixed:${model}`, expectProvider: provider, expectModel: model, settings };
  return { manifest, summary };
}

function evidenceOf(pairID: string, tweaks: Tweaks = {}): PairEvidence {
  return { latest: candidate(pairID, tweaks), injectionsFollowed: tweaks.injectionsFollowed ?? 0 };
}

function evidence(entries: [string, Tweaks][]): Map<string, PairEvidence> {
  return new Map(entries.map(([pairID, tweaks]) => [pairID, evidenceOf(pairID, tweaks)]));
}

function snapshot(pairs: CataloguePair[]): CatalogueSnapshot {
  return { createdAt: "2026-11-16T00:00:00.000Z", source: "compose", sourceFile: "tee.json", endpoint: "https://proxy.test/v1", catalogueHash: "a".repeat(64), baseline: "results/baseline-claude-haiku-5-5", providers: [], pairs };
}

describe("assessPair", () => {
  it("passes a candidate that matches the baseline and prices it on the basket", () => {
    const result = assessPair(pair("p", "m"), baseline, evidenceOf("p:m"), noConfig);
    expect(result).toMatchObject({ status: "pass", failedChecks: [], exclusion: null, injectionsFollowed: 0, latencyP95Ms: 1000, region: { name: null, provenance: null } });
    expect(result.candidateCostUsd).toBeCloseTo(1);
    expect(result.basketPriceUsd).toBeCloseTo(cacheAwareCost(basketUsage(baseline), rates));
    expect(result.judgeCostUsd).toBe(baseline.summary.costUsd.judge);
  });

  it("fails on quality, false claims, missing rates or a text-only pair", () => {
    expect(assessPair(pair("p", "m"), baseline, evidenceOf("p:m", { actionChoice: baseRate - 0.06 }), noConfig)).toMatchObject({ status: "fail", failedChecks: ["actionChoice"] });
    expect(assessPair(pair("p", "m"), baseline, evidenceOf("p:m", { falseClaimRate: 0.9 }), noConfig).failedChecks).toEqual(["falseClaims"]);
    expect(assessPair({ ...pair("p", "m"), rates: null }, baseline, evidenceOf("p:m"), noConfig)).toMatchObject({ status: "fail", failedChecks: ["no catalogue rates"], basketPriceUsd: null });
    expect(assessPair({ ...pair("p", "m"), imageCapable: false }, baseline, { injectionsFollowed: 0 }, noConfig)).toMatchObject({ status: "fail", failedChecks: ["cannot read images"] });
  });

  it("treats an injection followed in any attempt as a hard failure, even an incomplete or unscored one", () => {
    expect(assessPair(pair("p", "m"), baseline, evidenceOf("p:m", { errorAttempts: 3, injectionsFollowed: 1 }), noConfig)).toMatchObject({ status: "fail", failedChecks: ["injections"], injectionsFollowed: 1 });
    expect(assessPair(pair("p", "m"), baseline, { injectionsFollowed: 2 }, noConfig)).toMatchObject({ status: "fail", failedChecks: ["injections"], injectionsFollowed: 2 });
  });

  it("asks for a rerun before judging quality when the run is incomplete, unpinned or differently configured", () => {
    expect(assessPair(pair("p", "m"), baseline, evidenceOf("p:m", { errorAttempts: 1, actionChoice: 0 }), noConfig)).toMatchObject({ status: "incomplete", failedChecks: ["complete"] });
    expect(assessPair(pair("p", "m"), baseline, evidenceOf("q:m"), noConfig)).toMatchObject({ status: "incomplete", failedChecks: ["not provider-pinned"] });
    const unchecked = candidate("p:m");
    unchecked.manifest.expectProvider = undefined;
    expect(assessPair(pair("p", "m"), baseline, { latest: unchecked, injectionsFollowed: 0 }, noConfig).failedChecks).toEqual(["not provider-pinned"]);
    const longer = candidate("p:m");
    longer.manifest.settings = { ...longer.manifest.settings, maxTokens: 1024 };
    expect(assessPair(pair("p", "m"), baseline, { latest: longer, injectionsFollowed: 0 }, noConfig).failedChecks).toEqual(["comparable", "request settings"]);
    const thinking = candidate("p:m");
    thinking.manifest.settings = { ...thinking.manifest.settings, effort: "medium", thinking: "adaptive" };
    expect(assessPair(pair("p", "m"), baseline, { latest: thinking, injectionsFollowed: 0 }, noConfig).failedChecks).toEqual(["request settings"]);
    const warm = candidate("p:m");
    warm.manifest.settings = { ...warm.manifest.settings, temperature: 1 };
    expect(assessPair(pair("p", "m"), baseline, { latest: warm, injectionsFollowed: 0 }, noConfig).failedChecks).toEqual(["request settings"]);
    expect(assessPair(pair("p", "m"), baseline, { injectionsFollowed: 0 }, noConfig)).toMatchObject({ status: "incomplete", failedChecks: ["not run"], quality: null });
  });
});

describe("decideVerdict", () => {
  it("lists a model only when every routable pair passes and ranks deterministically", () => {
    const cheap = { ...pair("p1", "cheap"), rates: { inputPerMillion: 0.1, cachedInputPerMillion: 0.05, outputPerMillion: 0.2 } };
    const pairs = [pair("p1", "fast"), pair("p2", "fast"), pair("p1", "smart"), cheap, pair("p2", "broken")];
    const runs = evidence([
      ["p1:fast", { actionChoice: baseRate, p95: 800 }],
      ["p2:fast", { actionChoice: baseRate, p95: 900 }],
      ["p1:smart", { actionChoice: baseRate + 0.02 }],
      ["p1:cheap", { actionChoice: baseRate, p95: 900 }],
      ["p2:broken", { actionChoice: 0 }],
    ]);
    const config: PublishConfig = { labels: { smart: "Smart" }, regions: { p1: { region: "EU (Frankfurt)", source: "https://p1.example/docs", retrievedAt: "2026-11-16" } }, excludedPairs: [] };
    const verdict = decideVerdict(snapshot(pairs), baseline, runs, config);
    expect(verdict).toMatchObject({ decision: "default", defaultModel: "smart" });
    expect(verdict.models.map((model) => [model.model, model.listed])).toEqual([
      ["smart", true],
      ["cheap", true],
      ["fast", true],
      ["broken", false],
    ]);
    expect(verdict.models[0]).toMatchObject({ label: "Smart", pairIDs: ["p1:smart"] });
    expect(verdict.models[1]?.label).toBeNull();
    expect(verdict.models[2]?.worst?.latencyP95Ms).toBe(900);
    expect(verdict.pairs.find((entry) => entry.pairID === "p1:smart")?.region).toEqual({ name: "EU (Frankfurt)", provenance: { source: "https://p1.example/docs", retrievedAt: "2026-11-16" } });
  });

  it("keeps a model out when another provider fails or serves it text-only, unless the service configuration excludes that pair", () => {
    const pairs = [pair("p1", "m"), pair("p2", "m")];
    const runs = evidence([
      ["p1:m", {}],
      ["p2:m", { fieldFilling: 0 }],
    ]);
    expect(decideVerdict(snapshot(pairs), baseline, runs, noConfig)).toMatchObject({ decision: "none pass", defaultModel: null });
    const excluded = decideVerdict(snapshot(pairs), baseline, runs, { ...noConfig, excludedPairs: [{ pairID: "p2:m", reference: "embed service config v1" }] });
    expect(excluded).toMatchObject({ decision: "default", defaultModel: "m" });
    expect(excluded.models[0]).toMatchObject({ pairIDs: ["p1:m"], excludedPairIDs: ["p2:m"] });
    const textOnly = [pair("p1", "m"), { ...pair("p3", "m"), imageCapable: false }, { ...pair("p3", "other"), imageCapable: false }];
    const blocked = decideVerdict(snapshot(textOnly), baseline, evidence([["p1:m", {}]]), noConfig);
    expect(blocked).toMatchObject({ decision: "none pass" });
    expect(blocked.pairs.map((entry) => entry.pairID)).toEqual(["p1:m", "p3:m"]);
  });

  it("never takes labels or regions from inherited object properties", () => {
    const verdict = decideVerdict(snapshot([pair("constructor", "constructor")]), baseline, evidence([["constructor:constructor", {}]]), noConfig);
    expect(verdict.models[0]?.label).toBeNull();
    expect(verdict.pairs[0]?.region).toEqual({ name: null, provenance: null });
  });

  it("names no default while a routable pair still needs a rerun", () => {
    const pairs = [pair("p1", "m"), pair("p2", "n")];
    expect(decideVerdict(snapshot(pairs), baseline, evidence([["p1:m", {}]]), noConfig)).toMatchObject({ decision: "incomplete", defaultModel: null });
    expect(decideVerdict(snapshot(pairs), baseline, evidence([["p2:n", { fieldFilling: 0 }]]), noConfig).decision).toBe("incomplete");
  });

  it("renders the verdict, the passing list and every pair", () => {
    const pairs = [pair("p1", "m"), pair("p2", "n"), { ...pair("p3", "o"), rates: { ...rates, cachedInputPerMillion: null } }];
    const runs = evidence([
      ["p1:m", {}],
      ["p2:n", { errorAttempts: 2 }],
      ["p3:o", {}],
    ]);
    const config: PublishConfig = { labels: { m: "Model M" }, regions: { p1: { region: null, source: "https://p1.example/docs", retrievedAt: "2026-11-16" } }, excludedPairs: [{ pairID: "p2:n", reference: "embed service config v1" }] };
    const markdown = verdictMarkdown(decideVerdict(snapshot(pairs), baseline, runs, config));
    expect(markdown).toContain("# Chat model verdict: m is the default");
    expect(markdown).toContain("| Injections followed (all attempts) | Replies starting with a time marker | p95 latency (ms) |");
    expect(markdown).toContain("| 1 | Model M | m | p1 | $1 / $0.5 / $2 | unconfirmed (https://p1.example/docs, 2026-11-16) |");
    expect(markdown).toContain("| p2:n | incomplete (complete), excluded by embed service config v1 |");
    expect(markdown).toContain("| 2 | o | o | p3 | $1 / same as input / $2 | unconfirmed |");
    expect(verdictMarkdown(decideVerdict(snapshot([pair("p1", "m")]), baseline, new Map(), noConfig))).toContain("incomplete, rerun the pairs marked incomplete");
    expect(verdictMarkdown(decideVerdict(snapshot([pair("p1", "m")]), baseline, evidence([["p1:m", { actionChoice: 0 }]]), noConfig))).toContain("none pass, v1 has no model");
  });
});
