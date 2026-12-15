import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { judgeChunks } from "../../src/release/chunks.js";
import { main } from "../../src/release/cli.js";
import { loadReleasePreregistration } from "../../src/release/preregistration.js";
import type { RealtimeSummary } from "../../src/realtime/summary.js";
import type { ReleaseContext } from "../../src/release/cli.js";
import { fakeConnection, fakeSocket, instantClock } from "../realtime/helpers/fakeRealtime.js";

const packageRoot = path.join(import.meta.dirname, "..", "..");
let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
  server = undefined;
});

async function fakeProxy(text: string): Promise<string> {
  server = createServer((request, response) => {
    if (request.headers["x-wisp-proxy-auth"] !== "Bearer credential") {
      response.writeHead(401);
      response.end("{}");
      return;
    }
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    response.write(`${JSON.stringify({ type: "delta", delta: text.slice(0, 3) })}\n`);
    request.resume();
    request.on("end", () => {
      response.end(`${JSON.stringify({ type: "done", text, model: "voxtral-mini-4b-realtime", provider: "tinfoil", upstreamModel: "voxtral-mini-4b-realtime", router: { repo: "tinfoilsh/confidential-model-router", tag: "t", digest: "d" }, usage: { seconds: 1, cost: 0.002 } })}\n`);
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server?.address() as AddressInfo).port}`;
}

function context(env: NodeJS.ProcessEnv, overrides: Partial<ReleaseContext> = {}): ReleaseContext & { printed: string[] } {
  const printed: string[] = [];
  return {
    env,
    print: (text) => printed.push(text),
    packageRoot,
    resultsRoot: mkdtempSync(path.join(tmpdir(), "release-cli-")),
    clock: instantClock,
    runtime: { node: "v24.24.0", openssl: "3.5.10" },
    connect: async () => fakeConnection(() => fakeSocket("Create a payment link.")),
    decode: async () => Buffer.alloc(32_000),
    dirty: () => false,
    printed,
    ...overrides,
  };
}

function proxyEnv(url: string): NodeJS.ProcessEnv {
  return { PROXY_URL: url, PROXY_SERVICE_CREDENTIAL: "credential" };
}

describe("the release CLI", () => {
  it("prints its usage, and refuses a dirty harness, a missing proxy and an existing directory", async () => {
    const cli = context({});
    expect(await main(["nope"], cli)).toBe(2);
    expect(cli.printed[0]).toContain("release chunks");
    const dirty = context(proxyEnv("https://proxy.test"), { dirty: () => true });
    expect(await main(["gateway"], dirty)).toBe(2);
    expect(dirty.printed[0]).toContain("Commit the harness first");
    const noProxy = context({});
    expect(await main(["gateway"], noProxy)).toBe(2);
    expect(noProxy.printed[0]).toContain("Set PROXY_URL");
    const taken = context({ TINFOIL_API_KEY: "key" });
    mkdirSync(path.join(taken.resultsRoot, "same"));
    expect(await main(["chunks", "--label", "same"], taken)).toBe(2);
    expect(taken.printed[0]).toContain("already exists");
    const badMinutes = context(proxyEnv("https://proxy.test"));
    expect(await main(["soak-proxy", "--label", "bad", "--minutes", "1o"], badMinutes)).toBe(2);
    expect(badMinutes.printed[0]).toContain("--minutes must be a positive number");
    expect(existsSync(path.join(badMinutes.resultsRoot, "bad"))).toBe(false);
  });

  it("compares 200 and 250 ms chunks clip by clip and writes a verdict", async () => {
    const cli = context({ TINFOIL_API_KEY: "key" });
    expect(await main(["chunks", "--label", "release-chunks"], cli)).toBe(0);
    const directory = path.join(cli.resultsRoot, "release-chunks");
    const summary = JSON.parse(readFileSync(path.join(directory, "summary.json"), "utf8")) as { verdict: { chunkMs: number; passes: boolean; reasons: string[] }; planned: number };
    expect(summary.verdict.chunkMs).toBe(200);
    expect(summary.planned).toBeGreaterThan(0);
    expect(readFileSync(path.join(directory, "samples-200.jsonl"), "utf8").split("\n").length).toBe(readFileSync(path.join(directory, "samples-250.jsonl"), "utf8").split("\n").length);
    expect(readFileSync(path.join(directory, "summary.md"), "utf8")).toContain("| 200 ms |");
    const recorded = JSON.parse(readFileSync(path.join(directory, "summary.json"), "utf8")) as { summaries: Record<string, RealtimeSummary> };
    const candidate = recorded.summaries["200"] as RealtimeSummary;
    const comparator = recorded.summaries["250"] as RealtimeSummary;
    const { preregistration } = loadReleasePreregistration(packageRoot);
    const noBaseline = judgeChunks(preregistration, new Map([[200, candidate], [250, { ...comparator, languages: {} }]]), summary.planned);
    expect(noBaseline.passes).toBe(false);
    expect(noBaseline.reasons).toContain("en: no WER at 250 ms");
    const failingBaseline = judgeChunks(preregistration, new Map([[200, candidate], [250, { ...comparator, failures: { ...comparator.failures, count: summary.planned } }]]), summary.planned);
    expect(failingBaseline.reasons).toContain(`${summary.planned} failures of ${summary.planned} at 250 ms`);
  });

  it("streams long fixtures through the proxy, one at a time or all at once", async () => {
    const url = await fakeProxy("quatre cent cinquante euros");
    const cli = context(proxyEnv(url));
    const resultsRoot = cli.resultsRoot;
    mkdirSync(path.join(resultsRoot, "release-chunks"));
    writeFileSync(path.join(resultsRoot, "release-chunks", "samples-200.jsonl"), `${JSON.stringify({ clipID: "fr-1-eric", normalizedReference: "x", kind: "accuracy" })}\n\n${JSON.stringify({ clipID: "fr-2", normalizedReference: "y", kind: "latency" })}\n`);
    expect(await main(["long", "--languages", "fr", "--label", "one"], cli)).toBe(0);
    const summary = JSON.parse(readFileSync(path.join(resultsRoot, "one", "summary.json"), "utf8")) as { samples: { language: string; outcome: { kind: string }; errorRate: number; referenceBytes: number; windows: unknown[] }[] };
    expect(summary.samples).toHaveLength(1);
    expect(summary.samples[0]).toMatchObject({ language: "fr", outcome: { kind: "done" } });
    expect(summary.samples[0]?.referenceBytes).toBeGreaterThanOrEqual(15_360);
    expect(JSON.parse(readFileSync(path.join(resultsRoot, "one", "manifest.json"), "utf8"))).toMatchObject({ command: "long", preferredReferences: 2, endedAt: expect.any(String) });
    expect(await main(["long", "--languages", "en,ja", "--parallel", "--label", "two"], cli)).toBe(0);
    expect(readFileSync(path.join(resultsRoot, "two", "summary.md"), "utf8")).toContain("(2 at once)");
    const insecure = context({ PROXY_URL: "http://proxy.test", PROXY_SERVICE_CREDENTIAL: "credential" });
    expect(await main(["long"], insecure)).toBe(2);
    expect(insecure.printed[0]).toContain("Set PROXY_URL (https)");
  });

  it("measures the gateway pauses and burst, and a short soak", async () => {
    const url = await fakeProxy("create a payment link");
    const cli = context(proxyEnv(url));
    expect(await main(["gateway", "--label", "gateway"], cli)).toBe(0);
    const markdown = readFileSync(path.join(cli.resultsRoot, "gateway", "summary.md"), "utf8");
    expect(markdown).toContain("25 s pause");
    expect(markdown).toContain("60 s sent at once");
    expect(await main(["soak-proxy", "--label", "soak", "--minutes", "0.02"], cli)).toBe(0);
    const soak = JSON.parse(readFileSync(path.join(cli.resultsRoot, "soak", "summary.json"), "utf8")) as { outcome: { kind: string }; sentMinutes: number };
    expect(soak).toMatchObject({ outcome: { kind: "done" }, sentMinutes: 0.02 });
  });

  it("reports an error line and a refused request in the summaries", async () => {
    server = createServer((request, response) => {
      request.resume();
      if (request.url?.includes("realtime")) {
        response.writeHead(200);
        response.end(`${JSON.stringify({ type: "error", code: "timeout", message: "no audio", usage: null })}\n`);
      }
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const cli = context(proxyEnv(url));
    expect(await main(["gateway", "--label", "failing"], cli)).toBe(0);
    expect(readFileSync(path.join(cli.resultsRoot, "failing", "summary.md"), "utf8")).toContain("error timeout");
    expect(await main(["soak-proxy", "--label", "failing-soak", "--minutes", "0.01"], cli)).toBe(0);
    expect(readFileSync(path.join(cli.resultsRoot, "failing-soak", "summary.md"), "utf8")).toContain("error timeout: no audio");
  });
});
