import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../../src/cli.js";
import type { CliContext } from "../../src/cli.js";
import { dataDirectory, loadManifest } from "../../src/dataset.js";
import type { Summary } from "../../src/summary.js";
import { audioHash, startFakeProxy, transcript } from "../helpers/fakeProxy.js";
import { humanDirectory } from "../helpers/humanDataset.js";
import type { FakeProxy, ProxyRequest } from "../helpers/fakeProxy.js";

const packageRoot = path.join(import.meta.dirname, "..", "..");
const manifest = loadManifest();
const accuracyClips = manifest.clips.length - manifest.latencyClipIDs.length;
const clipsByAudio = new Map(manifest.clips.map((clip) => [audioHash(readFileSync(path.join(dataDirectory, clip.file))), clip]));
const references = new Map([...clipsByAudio].map(([hash, clip]) => [hash, clip.reference.replace(/\{([^|}]*)\|[^}]*\}/g, "$1")]));
let proxy: FakeProxy | undefined;

afterEach(async () => {
  await proxy?.close();
  proxy = undefined;
});

function context(): CliContext & { output: string[] } {
  const output: string[] = [];
  return { env: { PROXY_TOKEN: "Bearer secret" }, print: (text) => output.push(text), packageRoot, sleep: async () => undefined, output };
}

function packageServingVoxtral(): string {
  const root = mkdtempSync(path.join(tmpdir(), "dictation-package-"));
  for (const entry of ["data", "src"]) {
    symlinkSync(path.join(packageRoot, entry), path.join(root, entry));
  }
  const preregistration = JSON.parse(readFileSync(path.join(packageRoot, "preregistration.json"), "utf8")) as { served: Record<string, { modelID: string | null }> };
  preregistration.served = { ...preregistration.served, voxtral: { ...preregistration.served.voxtral, modelID: "voxtral-test" } };
  writeFileSync(path.join(root, "preregistration.json"), JSON.stringify(preregistration));
  return root;
}

function outDirectory(): string {
  return path.join(mkdtempSync(path.join(tmpdir(), "dictation-cli-")), "run");
}

function summaryOf(directory: string): Summary {
  return JSON.parse(readFileSync(path.join(directory, "summary.json"), "utf8")) as Summary;
}

function echo(request: ProxyRequest) {
  return transcript(references.get(request.audioHash) ?? "unknown clip", request.model, clipsByAudio.get(request.audioHash)?.durationSeconds);
}

describe("eval run", () => {
  it("scores the oracle at zero and the null client at one", async () => {
    const oracle = outDirectory();
    expect(await main(["run", "--client", "oracle", "--reps", "1", "--latency-runs", "2", "--out", oracle], context())).toBe(0);
    const summary = summaryOf(oracle);
    expect(summary.measuredErrors).toBe(0);
    expect(summary.overallWer.mean).toBe(0);
    expect(summary.languages.ja.mean).toBe(0);
    expect(summary.hallucinations.count).toBe(0);
    expect(summary.latency.webm?.samples).toBe(2);
    const blank = outDirectory();
    expect(await main(["run", "--client", "null", "--reps", "2", "--latency-runs", "1", "--out", blank], context())).toBe(0);
    expect(summaryOf(blank).overallWer.mean).toBeGreaterThan(0.99);
    expect(readFileSync(path.join(blank, "samples.jsonl"), "utf8").trim().split("\n")).toHaveLength(2 * accuracyClips + 2 + 2);
    expect(summaryOf(blank)).toMatchObject({ measuredErrors: 2, errors: { byKind: { emptyTranscript: 2 } } });
  });

  it("reads a dataset from another directory", async () => {
    const { directory } = humanDirectory();
    const run = outDirectory();
    expect(await main(["run", "--client", "oracle", "--reps", "1", "--latency-runs", "1", "--data", directory, "--out", run], context())).toBe(0);
    expect(JSON.parse(readFileSync(path.join(run, "manifest.json"), "utf8"))).toMatchObject({ synthetic: false });
    expect(readFileSync(path.join(run, "samples.jsonl"), "utf8")).toContain("fr-1-ana.webm");
  });

  it("runs both candidates through the proxy under their catalogue ids and writes a verdict", async () => {
    proxy = await startFakeProxy(echo);
    const servingVoxtral = { ...context(), packageRoot: packageServingVoxtral() };
    const runs = [outDirectory(), outDirectory()];
    for (const [index, model] of ["whisper", "voxtral"].entries()) {
      const args = ["run", "--model", model, "--base-url", proxy.baseURL, "--header", "X-Wisp-Proxy-Auth=PROXY_TOKEN", "--location", "eu-west", "--route-version", "abc123", "--reps", "1", "--latency-runs", "2", "--out", runs[index] ?? ""];
      expect(await main(args, servingVoxtral)).toBe(0);
    }
    expect([...new Set(proxy.requests.map((request) => request.model))]).toEqual(["whisper-large-v3", "voxtral-test"]);
    expect(proxy.requests[0]?.headers["x-wisp-proxy-auth"]).toBe("Bearer secret");
    const runManifest = JSON.parse(readFileSync(path.join(runs[0] ?? "", "manifest.json"), "utf8")) as Record<string, unknown>;
    expect(runManifest).toMatchObject({ routeVersion: "abc123", timeoutMs: 30000, accuracyAttempts: 3, model: "whisper", endpoint: proxy.baseURL, headerNames: ["X-Wisp-Proxy-Auth"], synthetic: true, normalizationVersion: 1 });
    expect(JSON.stringify(runManifest)).not.toContain("secret");
    const verdictFile = path.join(path.dirname(runs[0] ?? ""), "verdict");
    const output = context();
    expect(await main(["verdict", ...runs, "--out", verdictFile], { ...output, packageRoot: servingVoxtral.packageRoot })).toBe(0);
    expect(output.output.join("\n")).toContain("# Dictation verdict: confirm whisper");
    expect(readFileSync(verdictFile, "utf8")).toContain("# Dictation verdict");
    expect(JSON.parse(readFileSync(`${verdictFile}.json`, "utf8"))).toMatchObject({ decision: "confirm", provisional: true });
  });

  it("records failures in the errors sidecar and counts them", async () => {
    proxy = await startFakeProxy((request) => {
      if (request.fileName === "audio.mp4") {
        return { status: 502, body: JSON.stringify({ code: "unverified" }) };
      }
      return echo(request);
    });
    const directory = outDirectory();
    const output = context();
    const args = ["run", "--model", "whisper", "--base-url", proxy.baseURL, "--location", "eu-west", "--route-version", "abc123", "--reps", "1", "--latency-runs", "1", "--out", directory];
    expect(await main(args, output)).toBe(0);
    const errors = readFileSync(path.join(directory, "errors.jsonl"), "utf8").trim().split("\n");
    expect(errors.length).toBeGreaterThan(10);
    expect(JSON.parse(errors[0] ?? "{}")).toMatchObject({ errorKind: "unverified", phase: "accuracy" });
    const measured = errors.filter((line) => !line.includes('"phase":"warmup"'));
    expect(measured.length).toBe(errors.length - 1);
    expect(summaryOf(directory)).toMatchObject({ measuredErrors: measured.length, errors: { byKind: { unverified: errors.length } } });
    expect(output.output.some((line) => line.startsWith("error unverified on"))).toBe(true);
  });

  it("rejects an empty latency transcript instead of timing it", async () => {
    proxy = await startFakeProxy((request) => {
      if (references.get(request.audioHash)?.startsWith("Please create")) {
        return transcript("", request.model, 15);
      }
      return echo(request);
    });
    const directory = outDirectory();
    const args = ["run", "--model", "whisper", "--base-url", proxy.baseURL, "--location", "eu-west", "--route-version", "abc123", "--reps", "1", "--latency-runs", "2", "--out", directory];
    expect(await main(args, context())).toBe(0);
    const summary = summaryOf(directory);
    expect(summary).toMatchObject({ measuredErrors: 4, errors: { byKind: { emptyTranscript: 4 } } });
    expect(summary.latency.webm).toBeUndefined();
    const accuracySeconds = manifest.clips.filter((clip) => !manifest.latencyClipIDs.includes(clip.clipID)).reduce((sum, clip) => sum + clip.durationSeconds, 0);
    expect(summary.totals.seconds).toBeCloseTo(accuracySeconds + 6 * 15);
  });
});

describe("eval argument handling", () => {
  it("rejects bad input with exit code 2", async () => {
    const cases: [string[], RegExp][] = [
      [["nope"], /Usage/],
      [["run", "--client", "proxy"], /needs --model, --base-url, --location and --route-version/],
      [["run", "--model", "openai/whisper-large-v3", "--base-url", "https://proxy.example", "--location", "eu", "--route-version", "v1"], /--model must be one of the preregistered models: whisper, voxtral/],
      [["run", "--model", "whisper", "--base-url", "http://proxy.example", "--location", "eu", "--route-version", "v1"], /must use https/],
      [["run", "--model", "voxtral", "--base-url", "https://proxy.example", "--location", "eu", "--route-version", "v1"], /voxtral is not served by the proxy yet: preregistration.json gives it no modelID/],
      [["run", "--client", "oracle", "--label", "../escape"], /--label may only contain/],
      [["run", "--client", "oracle", "--reps", "0"], /--reps must be a positive integer/],
      [["run", "--client", "oracle", "--header", "X-Auth=MISSING"], /must be Name=ENV_VARIABLE/],
      [["run", "--client", "oracle", "--unknown"], /Unknown option/],
      [["verdict"], /Usage/],
    ];
    for (const [args, message] of cases) {
      const output = context();
      expect(await main(args, output)).toBe(2);
      expect(output.output.join("\n")).toMatch(message);
    }
  });

  it("never overwrites an existing results directory", async () => {
    const directory = outDirectory();
    expect(await main(["run", "--client", "oracle", "--reps", "1", "--latency-runs", "1", "--out", directory], context())).toBe(0);
    const output = context();
    expect(await main(["run", "--client", "oracle", "--reps", "1", "--latency-runs", "1", "--out", directory], output)).toBe(2);
    expect(output.output.join("\n")).toMatch(/already exists/);
    expect(existsSync(path.join(directory, "summary.md"))).toBe(true);
  });

  it("refuses a verdict on runs whose stored files do not validate", async () => {
    const runs = [outDirectory(), outDirectory()];
    for (const directory of runs) {
      await main(["run", "--client", "oracle", "--reps", "1", "--latency-runs", "1", "--out", directory], context());
      const file = path.join(directory, "manifest.json");
      const stored = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      delete stored.location;
      writeFileSync(file, JSON.stringify(stored));
    }
    const output = context();
    expect(await main(["verdict", ...runs], output)).toBe(2);
    expect(output.output.join("\n")).toMatch(/location/);
  });

  it("refuses a stored summary with an impossible rate", async () => {
    const runs = [outDirectory(), outDirectory()];
    for (const directory of runs) {
      await main(["run", "--client", "oracle", "--reps", "1", "--latency-runs", "1", "--out", directory], context());
      const file = path.join(directory, "summary.json");
      const stored = JSON.parse(readFileSync(file, "utf8")) as { overallWer: { mean: number } };
      stored.overallWer.mean = -1;
      writeFileSync(file, JSON.stringify(stored));
    }
    const output = context();
    expect(await main(["verdict", ...runs], output)).toBe(2);
    expect(output.output.join("\n")).toMatch(/overallWer/);
  });

  it("refuses a verdict on a single run", async () => {
    const directory = outDirectory();
    await main(["run", "--client", "oracle", "--reps", "1", "--latency-runs", "1", "--out", directory], context());
    const output = context();
    expect(await main(["verdict", directory], output)).toBe(2);
    expect(output.output.join("\n")).toMatch(/exactly one run of whisper and one of voxtral/);
  });
});
