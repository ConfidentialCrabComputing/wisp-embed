import path from "node:path";
import { describe, expect, it } from "vitest";
import { decide, loadPreregistration, verdictMarkdown } from "../src/verdict.js";
import { runOf, summaryWith } from "./helpers/runs.js";

const { preregistration: rules } = loadPreregistration(path.join(import.meta.dirname, "..", "preregistration.json"));
const hash = "prereg";

describe("decide", () => {
  it("confirms Whisper when it is within the gap of the better model", () => {
    const verdict = decide([runOf("whisper", summaryWith(0.08)), runOf("voxtral", summaryWith(0.05))], rules, hash);
    expect(verdict).toMatchObject({ decision: "confirm", model: "whisper", provisional: false });
    expect(verdict.models.every((entry) => entry.passes)).toBe(true);
  });

  it("replaces Whisper when it trails by more than the gap in one language", () => {
    const verdict = decide([runOf("whisper", summaryWith(0.05, {}, { ru: 0.14 })), runOf("voxtral", summaryWith(0.05, {}, { ru: 0.06 }))], rules, hash);
    expect(verdict).toMatchObject({ decision: "replace", model: "voxtral" });
    expect(verdict.models[0]).toMatchObject({ failedLanguages: ["ru"], russianPasses: false, latencyP95: { webm: 1200, mp4: 1300 } });
  });

  it("finds no model when both miss the absolute bound", () => {
    const verdict = decide([runOf("whisper", summaryWith(0.3)), runOf("voxtral", summaryWith(0.28))], rules, hash);
    expect(verdict).toMatchObject({ decision: "no model passes", model: null });
  });

  it("fails latency when p95 reaches the bound or samples are missing", () => {
    const slow = summaryWith(0.05, { latency: { webm: { codec: "opus", samples: 10, p50: 900, p95: 2000, clipSeconds: 14.6 } } });
    const none = summaryWith(0.05, { latency: {} });
    const verdict = decide([runOf("whisper", slow), runOf("voxtral", none)], rules, hash);
    expect(verdict.decision).toBe("no model passes");
    expect(verdict.models.map((entry) => entry.latencyPasses)).toEqual([false, false]);
  });

  it("compares unrounded latency against the strict bound and rounds only for display", () => {
    const edge = summaryWith(0.05, { latency: { webm: { codec: "opus", samples: 10, p50: 900, p95: 1999.6, clipSeconds: 14.6 }, mp4: { codec: "mp4a.40.2", samples: 10, p50: 900, p95: 1000, clipSeconds: 14.6 } } });
    const verdict = decide([runOf("whisper", edge), runOf("voxtral", summaryWith(0.05))], rules, hash);
    expect(verdict.models[0]?.latencyPasses).toBe(true);
    expect(verdictMarkdown(verdict, rules)).toContain("webm 2000 ms, mp4 1000 ms (true)");
  });

  it("fails latency when a container is missing or a sample was lost", () => {
    const short = summaryWith(0.05, { latency: { webm: { codec: "opus", samples: 8, p50: 800, p95: 900, clipSeconds: 14.6 }, mp4: { codec: "mp4a.40.2", samples: 10, p50: 800, p95: 900, clipSeconds: 14.6 } } });
    const webmOnly = summaryWith(0.05, { latency: { webm: { codec: "opus", samples: 10, p50: 800, p95: 900, clipSeconds: 14.6 } } });
    const verdict = decide([runOf("whisper", short), runOf("voxtral", webmOnly)], rules, hash);
    expect(verdict.models.map((entry) => entry.latencyPasses)).toEqual([false, false]);
  });

  it("asks for a relaunch when a language has no measurement", () => {
    expect(() => decide([runOf("whisper", summaryWith(0.05, {}, { ja: null })), runOf("voxtral", summaryWith(0.05))], rules, hash)).toThrow(/Relaunch.*whisper-run/);
  });

  it("warns on hallucination and marks synthetic runs provisional", () => {
    const hallucinating = summaryWith(0.05, { hallucinations: { count: 2, samples: 9, clipIDs: ["silence.webm"] } });
    const verdict = decide([runOf("whisper", hallucinating, { synthetic: true }), runOf("voxtral", summaryWith(0.05), { synthetic: true })], rules, hash);
    expect(verdict).toMatchObject({ decision: "confirm", provisional: true });
    expect(verdict.models[0]?.hallucinationWarning).toBe(true);
  });

  it("refuses anything but one run of each candidate", () => {
    expect(() => decide([runOf("whisper", summaryWith(0.05))], rules, hash)).toThrow(/exactly one run/);
    expect(() => decide([runOf("whisper", summaryWith(0.05)), runOf("whisper", summaryWith(0.05))], rules, hash)).toThrow(/exactly one run/);
  });

  it("tolerates one error and one lost latency sample", () => {
    const tolerated = summaryWith(0.05, { measuredErrors: 1, clipSuccesses: { "en-1": 2 }, latency: { webm: { codec: "opus", samples: 9, p50: 800, p95: 900, clipSeconds: 15 }, mp4: { codec: "mp4a.40.2", samples: 10, p50: 800, p95: 900, clipSeconds: 15 } } });
    expect(decide([runOf("whisper", tolerated), runOf("voxtral", summaryWith(0.05))], rules, hash).decision).toBe("confirm");
  });

  it("refuses failing, incomparable, unproven or differently preregistered runs", () => {
    const voxtral = runOf("voxtral", summaryWith(0.05));
    expect(() => decide([runOf("whisper", summaryWith(0.05, { measuredErrors: 2 })), voxtral], rules, hash)).toThrow(/Relaunch.*whisper-run/);
    expect(() => decide([runOf("whisper", summaryWith(0.05, { clipSuccesses: { "en-1": 1 } })), voxtral], rules, hash)).toThrow(/Relaunch.*whisper-run/);
    expect(() => decide([runOf("whisper", summaryWith(0.05, { clipSuccesses: { "en-1": 66 } }), { reps: 100 }), runOf("voxtral", summaryWith(0.05), { reps: 100 })], rules, hash)).toThrow(/Relaunch.*whisper-run/);
    const misrouted = summaryWith(0.05, { errors: { count: 1, byKind: { servedModelMismatch: 1 } } });
    expect(() => decide([runOf("whisper", misrouted), voxtral], rules, hash)).toThrow(/Served identity differs.*whisper-run/);
    expect(() => decide([runOf("whisper", summaryWith(0.05, { providers: ["other"] })), voxtral], rules, hash)).toThrow(/whisper-run served other openai\/whisper-large-v3/);
    expect(() => decide([runOf("whisper", summaryWith(0.05), {}, ["openai/whisper-small"]), voxtral], rules, hash)).toThrow(/Served identity differs.*whisper-run served redpill openai\/whisper-small/);
    expect(() => decide([runOf("whisper", summaryWith(0.05), { datasetHash: "other", reps: 1 }), voxtral], rules, hash)).toThrow(/datasetHash, reps differ/);
    expect(() => decide([runOf("whisper", summaryWith(0.05), { location: "us-east", endpoint: "https://proxy.test/staging", timeoutMs: 1 }), voxtral], rules, hash)).toThrow(/endpoint, location, timeoutMs differ/);
    expect(() => decide([runOf("whisper", summaryWith(0.05), { harnessHash: "edited" }), voxtral], rules, hash)).toThrow(/harnessHash differ/);
    expect(() => decide([runOf("whisper", summaryWith(0.05)), voxtral], rules, "changed")).toThrow(/different preregistration/);
  });
});

describe("verdictMarkdown", () => {
  it("states the rules, the decision and the provisional warning", () => {
    const verdict = decide([runOf("whisper", summaryWith(0.05, {}, { ru: 0.2 }), { synthetic: true }), runOf("voxtral", summaryWith(0.05))], rules, hash);
    const markdown = verdictMarkdown(verdict, rules);
    expect(markdown).toContain("# Dictation verdict: replace voxtral");
    expect(markdown).toContain("Russian at most 15%");
    expect(markdown).toContain("**Provisional:**");
    expect(markdown).toContain("| whisper | redpill openai/whisper-large-v3 | ru | true | false | webm 1200 ms, mp4 1300 ms (true) | false |");
    const none = verdictMarkdown(decide([runOf("whisper", summaryWith(0.5)), runOf("voxtral", summaryWith(0.5))], rules, hash), rules);
    expect(none).toContain("# Dictation verdict: no model passes\n");
    expect(none).not.toContain("Provisional");
  });
});
