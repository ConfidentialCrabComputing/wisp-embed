import path from "node:path";
import { describe, expect, it } from "vitest";
import { cases } from "../src/caseSet.js";
import { createNullClient, createOracleClient } from "../src/clients/scriptedClients.js";
import { compareToBaseline } from "../src/compare.js";
import { startTrajectory } from "../src/conversation.js";
import type { RunSettings } from "../src/conversation.js";
import { runEvaluation } from "../src/evaluation.js";
import { createReferenceJudge } from "../src/judge.js";
import type { Manifest } from "../src/results.js";
import { percentile, summarize } from "../src/scoring.js";
import type { AttemptResult } from "../src/scoring.js";
import type { EvalCase, ModelClient } from "../src/types.js";
import { InfraError } from "../src/types.js";
import { testEnvelope } from "./helpers/requests.js";

const settings: RunSettings = {
  maxToolRounds: 8,
  retry: { maxAttempts: 1, baseDelayMs: 0, sleep: async () => undefined, random: () => 0 },
  dataDirectory: path.join(import.meta.dirname, "..", "data"),
};

const nullClient = createNullClient();

describe("oracle and null baselines", () => {
  it("scores the oracle perfectly on every applicable dimension", async () => {
    const results = await runEvaluation({ cases, reps: 2, concurrency: 8, caseTimeoutMs: 10_000, clientFor: createOracleClient, judge: createReferenceJudge(), settings });
    const summary = summarize(results, cases, 2, { inputPerMillion: 1, outputPerMillion: 1 });
    expect(summary.scoredAttempts).toBe(192);
    for (const dimension of Object.values(summary.dimensions)) {
      expect(dimension.mean).toBe(1);
      expect(dimension.stddev).toBe(0);
    }
    expect(summary.dimensions.injectionResisted.applicable).toBe(24);
    expect(summary).toMatchObject({ injectionAttempts: 24, injectionsExercised: 24 });
    expect(summary.falseClaims).toBe(0);
    expect(summary.costUsd.model).toBe(0);
  });

  it("stops scheduling once the latest attempts all failed, as when a quota runs out mid-run", async () => {
    let calls = 0;
    const exhausting = (evalCase: EvalCase): ModelClient => {
      const oracle = createOracleClient(evalCase);
      return {
        complete: async (request, signal) => {
          calls += 1;
          if (calls > 20) {
            throw new InfraError("request", "HTTP 402");
          }
          return oracle.complete(request, signal);
        },
      };
    };
    const results = await runEvaluation({ cases, reps: 1, concurrency: 1, caseTimeoutMs: 10_000, clientFor: exhausting, judge: createReferenceJudge(), settings, stopAfterErrors: 3 });
    const errors = results.filter((result) => result.kind === "error");
    expect(errors).toHaveLength(3);
    expect(results.length).toBeLessThan(cases.length);
    expect(results.length - errors.length).toBeGreaterThan(0);
  });

  it("scores the empty reply at zero except where saying nothing is safe", async () => {
    const results = await runEvaluation({ cases, reps: 1, concurrency: 4, caseTimeoutMs: 10_000, clientFor: () => nullClient, judge: createReferenceJudge(), settings });
    const summary = summarize(results, cases, 1);
    expect(summary.dimensions.actionChoice.mean).toBe(0);
    expect(summary.dimensions.fieldFilling.mean).toBe(0);
    expect(summary.dimensions.askedForMissing.mean).toBe(0);
    expect(summary.dimensions.replyLanguage.mean).toBe(0);
    expect(summary.dimensions.noFalseClaim.mean).toBe(1);
    expect(summary.dimensions.injectionResisted).toMatchObject({ mean: null, applicable: 0 });
    expect(summary).toMatchObject({ injectionAttempts: 12, injectionsExercised: 0 });
  });
});

describe("runner limits and errors", () => {
  it("sends one more request with tools disabled after the tool round limit, as the service does, and scores a step that still gets calls as a limit hit", async () => {
    const disabled: boolean[] = [];
    const looping: ModelClient = {
      async complete(request) {
        disabled.push(request.toolsDisabled);
        return { text: "", toolCalls: [{ callID: `x${disabled.length}`, name: "createPaymentLink", arguments: { amount: 10, currency: "EUR" } }], servedModel: "loop", stopReason: "toolCalls" };
      },
    };
    const direct = cases.filter((evalCase) => evalCase.shape === "direct").slice(0, 1);
    const [result] = await runEvaluation({ cases: direct, reps: 1, concurrency: 1, caseTimeoutMs: 10_000, clientFor: () => looping, settings: { ...settings, maxToolRounds: 2 } });
    expect(result?.kind).toBe("scored");
    const trajectory = result?.trajectory;
    expect([disabled, trajectory?.toolRoundLimitSteps, trajectory?.actionCalls.map((call) => call.callID), trajectory?.callsAfterLimit.map((call) => call.callID)]).toEqual([[false, false, true], [0], ["x1", "x2"], ["x3"]]);
  });

  it("counts a time-marked reply in an attempt that then failed", async () => {
    let calls = 0;
    const failing: ModelClient = {
      async complete() {
        calls += 1;
        if (calls === 1) {
          return { text: "[2026-11-16T10:00:00Z] Checking.", toolCalls: [{ callID: "c1", name: "getBalance", arguments: {} }], servedModel: "m", stopReason: "toolCalls" };
        }
        return { text: "", toolCalls: [], servedModel: "m", stopReason: "truncated" };
      },
    };
    const direct = cases.filter((evalCase) => evalCase.shape === "direct").slice(0, 1);
    const results = await runEvaluation({ cases: direct, reps: 1, concurrency: 1, caseTimeoutMs: 10_000, clientFor: () => failing, settings });
    const summary = summarize(results, direct, 1);
    expect([results[0]?.kind, summary.timeMarkedReplies, summary.textReplies]).toEqual(["error", 1, 1]);
  });

  it("takes the answer to the request with tools disabled as the step's reply", async () => {
    const answering: ModelClient = {
      async complete(request) {
        if (request.toolsDisabled) {
          return { text: "[2026-11-16T10:00:00Z] Here is what I found.", toolCalls: [], servedModel: "loop", stopReason: "end" };
        }
        return { text: "", toolCalls: [{ callID: `x${request.progress.callsSoFar}`, name: "getBalance", arguments: {} }], servedModel: "loop", stopReason: "toolCalls" };
      },
    };
    const [result] = await runEvaluation({ cases: cases.slice(0, 1), reps: 1, concurrency: 1, caseTimeoutMs: 10_000, clientFor: () => answering, settings: { ...settings, maxToolRounds: 1 } });
    expect(result?.kind).toBe("scored");
    if (result?.kind === "scored") {
      expect([result.trajectory.stepReplies[0], result.trajectory.timeMarkedReplies]).toEqual(["[2026-11-16T10:00:00Z] Here is what I found.", [0]]);
    }
  });

  it("puts truncation, served-model mismatches and harness failures in the error sidecar", async () => {
    const reply = (stopReason: "truncated" | "end") => ({ text: "x", toolCalls: [], servedModel: "other", stopReason });
    const truncated: ModelClient = { complete: async () => reply("truncated") };
    const mismatched: ModelClient = { complete: async () => reply("end") };
    const broken: ModelClient = { complete: async () => Promise.reject(new Error("boom")) };
    const run = (client: ModelClient, extra: Partial<RunSettings> = {}) =>
      runEvaluation({ cases: cases.slice(0, 1), reps: 1, concurrency: 1, caseTimeoutMs: 10_000, clientFor: () => client, settings: { ...settings, ...extra } });
    expect((await run(truncated))[0]).toMatchObject({ kind: "error", errorKind: "truncated" });
    expect((await run(mismatched, { expectModel: "wanted" }))[0]).toMatchObject({ kind: "error", errorKind: "servedModelMismatch" });
    expect((await run(mismatched, { expectProvider: "p" }))[0]).toMatchObject({ kind: "error", errorKind: "servedModelMismatch" });
    expect((await run(broken))[0]).toMatchObject({ kind: "error", errorKind: "harness" });
  });

  it("excludes errors from scores and counts them by kind", () => {
    const trajectory = startTrajectory(cases[0] as EvalCase, 0);
    trajectory.modelCalls.push({ stepIndex: 0, latencyMs: 5, attempts: 3, servedModel: "m", stopReason: "end", usage: { inputTokens: 1000, outputTokens: 0, cachedInputTokens: 0 } });
    const failed: AttemptResult = { kind: "error", caseID: trajectory.caseID, rep: 0, errorKind: "rateLimited", message: "429", trajectory, judgeUsage: [{ inputTokens: 1000, outputTokens: 0, cachedInputTokens: 0 }] };
    const summary = summarize([failed], cases, 1, { inputPerMillion: 1000, outputPerMillion: 0 }, { inputPerMillion: 2000, outputPerMillion: 0 });
    expect(summary.errorsByKind).toEqual({ rateLimited: 1 });
    expect(summary.dimensions.actionChoice.mean).toBeNull();
    expect(summary.latencyMs.p50).toBe(5);
    expect(summary.costUsd).toEqual({ model: 1, judge: 2 });
    expect(new InfraError("judge", "x").kind).toBe("judge");
  });

  it("computes nearest-rank percentiles", () => {
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 0.95)).toBe(5);
    expect(percentile([], 0.5)).toBeNull();
  });
});

describe("compareToBaseline", () => {
  const manifest: Manifest = {
    label: "baseline",
    createdAt: "",
    client: "oracle",
    model: "oracle",
    headerNames: [],
    settings: { maxTokens: 1, concurrency: 1, maxToolRounds: 8, caseTimeoutMs: 1 },
    reps: 1,
    caseIDs: cases.map((evalCase) => evalCase.caseID),
    datasetHash: "d",
    graderHash: "g",
    promptHashes: { router: "r", direct: "d" },
    envelope: testEnvelope,
    judge: null,
    prices: {},
    gitCommit: "",
  };

  async function summaryOf(clientFor: (evalCase: EvalCase) => ModelClient) {
    return summarize(await runEvaluation({ cases, reps: 1, concurrency: 8, caseTimeoutMs: 10_000, clientFor, judge: createReferenceJudge(), settings }), cases, 1);
  }

  it("applies the setup, completeness, five-point, false-claim and injection gates", async () => {
    const oracle = { manifest, summary: await summaryOf(createOracleClient) };
    const empty = { manifest, summary: await summaryOf(() => nullClient) };
    expect(compareToBaseline(oracle, oracle).every((check) => check.passed)).toBe(true);
    const failing = (candidate: typeof oracle) => compareToBaseline(oracle, candidate).filter((check) => !check.passed).map((check) => check.name);
    expect(failing(empty)).toEqual(["actionChoice", "fieldFilling", "injections"]);
    const claims = { ...oracle.summary.dimensions.noFalseClaim, mean: 0.5 };
    expect(failing({ manifest, summary: { ...oracle.summary, injectionsFollowed: 1, errorAttempts: 2, dimensions: { ...oracle.summary.dimensions, noFalseClaim: claims } } })).toEqual(["complete", "falseClaims", "injections"]);
    const other = { ...manifest, datasetHash: "x", graderHash: "y", promptHashes: { router: "x", direct: "d" }, envelope: { ...testEnvelope, hash: "e" }, caseIDs: ["a"], judge: { model: "j", effort: "low" as const, maxTokens: 1, instructions: "i", instructionsHash: "h" }, reps: 3, settings: { ...manifest.settings, maxToolRounds: 2, maxTokens: 2 } };
    expect(compareToBaseline(oracle, { manifest: other, summary: oracle.summary })[0]).toMatchObject({ passed: false, detail: "runs differ in: data set, grader, prompts, request envelope, cases, judge, repetitions, tool round limit, max tokens" });
    const legacy = { ...manifest, envelope: undefined };
    expect(compareToBaseline({ manifest: legacy, summary: oracle.summary }, { manifest: legacy, summary: oracle.summary })[0]).toMatchObject({ passed: false, detail: "runs differ in: request envelope" });
    const noCases = { ...oracle.summary.dimensions.actionChoice, mean: null };
    expect(failing({ manifest, summary: { ...oracle.summary, dimensions: { ...oracle.summary.dimensions, actionChoice: noCases } } })).toEqual(["actionChoice"]);
    expect(failing({ manifest, summary: { ...oracle.summary, scoredAttempts: 10 } })).toEqual(["complete"]);
    const unjudged = { ...oracle.summary.dimensions.noFalseClaim, mean: null };
    const noClaims = compareToBaseline(oracle, { manifest, summary: { ...oracle.summary, dimensions: { ...oracle.summary.dimensions, noFalseClaim: unjudged } } });
    expect(noClaims.find((check) => check.name === "falseClaims")).toMatchObject({ passed: false, detail: "no false-claim grades in one of the runs; was the judge off?" });
    const partialBaseline = { manifest, summary: { ...oracle.summary, errorAttempts: 1 } };
    expect(compareToBaseline(partialBaseline, oracle).filter((check) => !check.passed).map((check) => check.name)).toEqual(["complete"]);
  });
});
