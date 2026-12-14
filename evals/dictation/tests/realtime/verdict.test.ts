import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadRealtimePreregistration } from "../../src/realtime/preregistration.js";
import { verdictMarkdown } from "../../src/realtime/report.js";
import { decideRealtime } from "../../src/realtime/verdict.js";
import { realtimeRun, whisperRun } from "./helpers/runDirectories.js";

const { preregistration: rules, hash } = loadRealtimePreregistration(path.join(import.meta.dirname, "..", "..", "preregistration-realtime.json"));

describe("the realtime verdict", () => {
  it("proceeds to an opt-in implementation when accuracy, latency and reliability pass, and hashes every raw file", () => {
    const verdict = decideRealtime(realtimeRun(rules, hash), whisperRun(), rules, hash);
    expect(verdict.outcome).toBe("proceed to an opt-in implementation");
    expect(verdict.provisional).toBe(true);
    expect(Object.keys(verdict.files)).toEqual(["realtime/manifest.json", "realtime/samples.jsonl", "realtime/errors.jsonl", "comparator/manifest.json", "comparator/samples.jsonl", "comparator/errors.jsonl"]);
    expect(verdict.languages.every((check) => check.passes)).toBe(true);
    const markdown = verdictMarkdown(verdict, rules, { realtime: "voxtral-test", comparator: "whisper-test" });
    expect(markdown).toContain("# Realtime dictation verdict: proceed to an opt-in implementation");
    expect(markdown).toContain("**Provisional:**");
    expect(markdown).toContain("never replaces the default model");
  });

  it("stops when a base language fails its ceiling or is too far behind the comparator", () => {
    expect(decideRealtime(realtimeRun(rules, hash, { ruRate: 0.17 }), whisperRun(), rules, hash)).toMatchObject({ outcome: "stop", reasons: ["accuracy fails for ru"] });
    expect(decideRealtime(realtimeRun(rules, hash, { rate: 0.15 }), whisperRun(0.05), rules, hash).outcome).toBe("stop");
  });

  it("asks for another spike when accuracy passes but latency or reliability fails", () => {
    expect(decideRealtime(realtimeRun(rules, hash, { endToDoneMs: 1600 }), whisperRun(), rules, hash).reasons[0]).toContain("p95 is 1600 ms");
    expect(decideRealtime(realtimeRun(rules, hash, { failures: 2 }), whisperRun(), rules, hash)).toMatchObject({ outcome: "another spike", reasons: ["2 failed sessions, over 1"] });
  });

  it("treats failed latency sessions as failures, not as a missing run", () => {
    expect(decideRealtime(realtimeRun(rules, hash, { latencySamples: 18, latencyFailures: 2 }), whisperRun(), rules, hash)).toMatchObject({ outcome: "another spike", reasons: ["2 failed sessions, over 1"] });
  });

  it("never lets out-of-coverage failures decide", () => {
    expect(decideRealtime(realtimeRun(rules, hash, { extraFailures: 5 }), whisperRun(), rules, hash).outcome).toBe("proceed to an opt-in implementation");
  });

  it("is invalid when the runs cannot be compared", () => {
    expect(decideRealtime(realtimeRun(rules, hash), whisperRun(0.08, "voxtral"), rules, hash).reasons[0]).toContain("not whisper");
    expect(decideRealtime(realtimeRun(rules, hash, { datasetHash: "other" }), whisperRun(), rules, hash).reasons).toContain("the two runs used different base datasets or normalizations");
    expect(decideRealtime(realtimeRun(rules, "another"), whisperRun(), rules, hash).reasons).toContain("the realtime run was not made under this preregistration");
    expect(decideRealtime(realtimeRun(rules, hash, { dirty: true }), whisperRun(), rules, hash).reasons).toContain("the realtime run was made from uncommitted code");
    expect(decideRealtime(realtimeRun(rules, hash), whisperRun(0.08, "whisper", 3, 2), rules, hash).reasons).toContain("the comparator run has 16 of 18 accuracy samples, so its rates are not comparable");
    expect(decideRealtime(realtimeRun(rules, hash), whisperRun(0.08, "whisper", 1), rules, hash).reasons).toEqual(["the comparator run has 1 repetitions, not 3", "the comparator run has 6 of 18 accuracy samples, so its rates are not comparable"]);
    expect(decideRealtime(realtimeRun(rules, hash), whisperRun(0.08, "whisper", 5), rules, hash).reasons).toEqual(["the comparator run has 5 repetitions, not 3"]);
    expect(decideRealtime(realtimeRun(rules, hash, { unrecorded: 4 }), whisperRun(), rules, hash).reasons[0]).toMatch(/^the realtime run recorded \d+ of its \d+ planned sessions$/);
    expect(decideRealtime(realtimeRun(rules, hash, { latencySamples: 5, unrecorded: 15 }), whisperRun(), rules, hash).reasons[0]).toMatch(/recorded \d+ of its \d+ planned sessions/);
    const verdict = decideRealtime(realtimeRun(rules, hash), whisperRun(0.08, "voxtral"), rules, hash);
    expect(verdict.outcome).toBe("invalid");
  });
});
