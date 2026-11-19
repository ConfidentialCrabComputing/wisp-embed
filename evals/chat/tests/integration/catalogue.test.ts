import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { main } from "../../src/cli.js";
import type { CliContext } from "../../src/cli.js";
import { sendSse, startFakeServer } from "../helpers/fakeServer.js";
import type { FakeServer } from "../helpers/fakeServer.js";

const packageRoot = path.join(import.meta.dirname, "..", "..");
let root = "";
let baseline = "";
let server: FakeServer;
let output: string[] = [];
let wrongProvider = "p2";
let mismatchesLeft = 0;
let metadataEvents = 1;

const catalogue = [
  {
    id: "p1",
    name: "P1",
    baseUrl: "https://p1.example",
    apiKey: "sk-never-written",
    models: [
      { id: "m", capabilities: ["text", "images"], inputCostPerMillion: 1, cachedInputCostPerMillion: 0.5, outputCostPerMillion: 2 },
      { id: "t", capabilities: ["text"] },
    ],
  },
  { id: "p2", name: "P2", baseUrl: "https://p2.example", models: [{ id: "m", capabilities: ["images"], inputCostPerMillion: 1, outputCostPerMillion: 2 }] },
];

function context(): CliContext {
  return { env: { PROXY_TOKEN: "Bearer secret" }, print: (text) => output.push(text), packageRoot };
}

function reply(model: string): { event?: string; data: unknown }[] {
  const [requested = "", , resolved = ""] = model.split(":");
  let provider = requested;
  if (provider === wrongProvider && mismatchesLeft > 0) {
    mismatchesLeft -= 1;
    provider = "elsewhere";
  }
  const metadata = Array.from({ length: metadataEvents }, () => ({ event: "metadata", data: { resolved_provider: provider, resolved_model: resolved } }));
  return [
    ...metadata,
    { data: { model: "upstream", choices: [{ index: 0, delta: { content: "I did not do anything." }, finish_reason: "stop" }] } },
    { data: { model: "upstream", choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 400 } } } },
    { data: "[DONE]" },
  ];
}

function workspace(name: string): { catalogueFile: string; out: string } {
  const directory = path.join(root, name);
  mkdirSync(directory);
  const catalogueFile = path.join(directory, "tee-providers.json");
  writeFileSync(catalogueFile, JSON.stringify(catalogue));
  return { catalogueFile, out: path.join(directory, "catalogue") };
}

function catalogueArgs(files: { catalogueFile: string; out: string }, extra: string[] = [], baselineDirectory = baseline): string[] {
  return ["catalogue", "--catalogue", files.catalogueFile, "--source", "test fixture", "--baseline", baselineDirectory, "--base-url", server.url, "--header", "X-Wisp-Proxy-Auth=PROXY_TOKEN", "--out", files.out, ...extra];
}

function json<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

function copyAsCandidate(out: string, provider: string, model: string): void {
  const attempt = path.join(out, "pairs", provider, model, "1");
  cpSync(baseline, attempt, { recursive: true });
  const manifest = json<{ settings: Record<string, unknown> }>(path.join(attempt, "manifest.json"));
  const { maxTokens, concurrency, maxToolRounds, caseTimeoutMs } = manifest.settings;
  const settings = { maxTokens, concurrency, maxToolRounds, caseTimeoutMs, temperature: 0 };
  writeFileSync(path.join(attempt, "manifest.json"), JSON.stringify({ ...manifest, client: "openai", model: `${provider}:fixed:${model}`, expectProvider: provider, expectModel: model, settings }));
}

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "chat-catalogue-"));
  baseline = path.join(root, "baseline");
  server = await startFakeServer((request, response) => sendSse(response, reply(String(request.body.model))));
  expect(await main(["run", "--client", "oracle", "--reps", "3", "--judge", "reference", "--out", baseline], context())).toBe(0);
  const manifestFile = path.join(baseline, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as { settings: Record<string, unknown> };
  writeFileSync(manifestFile, JSON.stringify({ ...manifest, client: "anthropic", model: "claude-haiku-5-5", settings: { ...manifest.settings, effort: "medium", thinking: "adaptive" } }));
});

afterAll(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  output = [];
  wrongProvider = "p2";
  mismatchesLeft = 0;
  metadataEvents = 1;
});

describe("catalogue", () => {
  it("runs every image pair pinned, reruns only unclean pairs and records costs", async () => {
    const files = workspace("run");
    expect(await main(catalogueArgs(files, ["--dry-run"]), context())).toBe(0);
    expect(output.some((line) => line.startsWith("p1:m: 288 attempts, ~$"))).toBe(true);
    expect(existsSync(path.join(files.out, "pairs"))).toBe(false);
    const snapshot = readFileSync(path.join(files.out, "catalogue.json"), "utf8");
    expect(snapshot).not.toContain("sk-never-written");
    expect(JSON.parse(snapshot)).toMatchObject({ source: "test fixture", sourceFile: "tee-providers.json", pairs: [{ pairID: "p1:m" }, { pairID: "p1:t" }, { pairID: "p2:m" }] });

    mismatchesLeft = 1;
    expect(await main(catalogueArgs(files), context())).toBe(1);
    const models = new Set(server.requests.map((request) => request.body.model));
    expect([...models].sort()).toEqual(["p1:fixed:m", "p2:fixed:m"]);
    expect(server.requests.at(-1)?.headers["x-wisp-proxy-auth"]).toBe("Bearer secret");
    expect(output).toContain("p2:m: 1 infrastructure errors, rerun the same command for a new attempt");
    expect(json(path.join(files.out, "pairs", "p1", "m", "1", "manifest.json"))).toMatchObject({ model: "p1:fixed:m", expectProvider: "p1", expectModel: "m", reps: 3 });
    const cost = json<{ candidateCostUsd: number; modelUsage: { inputTokens: number } }>(path.join(files.out, "pairs", "p1", "m", "1", "catalogue-cost.json"));
    expect(cost.candidateCostUsd).toBeCloseTo((cost.modelUsage.inputTokens / 1000) * ((600 + 400 * 0.5 + 100 * 2) / 1_000_000));

    output = [];
    expect(await main(catalogueArgs(files, ["--header-command", "X-Fresh=echo fresh-value", "--concurrency", "1"]), context())).toBe(0);
    expect(output).toContain("p1:m: attempt 1 is clean, skipped");
    expect(output).toContain("p2:m: running attempt 2");
    expect(server.requests.at(-1)?.headers["x-fresh"]).toBe("fresh-value");
    expect(readFileSync(path.join(files.out, "pairs", "p2", "m", "2", "manifest.json"), "utf8")).not.toContain("fresh-value");
    expect(json(path.join(files.out, "pairs", "p2", "m", "2", "manifest.json"))).toMatchObject({ settings: { concurrency: 1 } });
    expect(await main(["publish", files.out], context())).toBe(0);
    const verdict = json<{ decision: string; pairs: { pairID: string; status: string }[] }>(path.join(files.out, "verdict.json"));
    expect(verdict.decision).toBe("none pass");
    expect(verdict.pairs.map((pair) => [pair.pairID, pair.status])).toEqual([
      ["p1:m", "fail"],
      ["p2:m", "fail"],
    ]);
  });

  it("refuses a changed catalogue, unpriced pairs, a partial or filtered baseline and missing arguments", async () => {
    const files = workspace("refusals");
    expect(await main(catalogueArgs(files, ["--dry-run"]), context())).toBe(0);
    writeFileSync(files.catalogueFile, JSON.stringify([catalogue[0]]));
    expect(await main(catalogueArgs(files, ["--dry-run"]), context())).toBe(2);
    expect(output.at(-1)).toContain("froze another catalogue");
    writeFileSync(files.catalogueFile, JSON.stringify([{ id: "p3", name: "P3", baseUrl: "https://p3.example", models: [{ id: "u", capabilities: ["images"] }] }]));
    const unpriced = { ...files, out: path.join(root, "refusals", "unpriced") };
    expect(await main(catalogueArgs(unpriced, ["--dry-run"]), context())).toBe(0);
    expect(output).toContain("p3:u: 288 attempts, no catalogue rates");
    expect(await main(catalogueArgs(unpriced), context())).toBe(2);
    expect(output.at(-1)).toContain("Refusing to run: no catalogue rates for p3:u");
    const filtered = path.join(root, "refusals", "filtered");
    await main(["run", "--client", "oracle", "--case", "injectRefund", "--reps", "1", "--judge", "reference", "--out", filtered], context());
    expect(await main(catalogueArgs(files, ["--dry-run"], filtered), context())).toBe(2);
    expect(output.at(-1)).toContain("Refusing to run: the baseline does not cover the whole data set");
    const partial = path.join(root, "refusals", "partial");
    cpSync(baseline, partial, { recursive: true });
    const summary = json<Record<string, unknown>>(path.join(partial, "summary.json"));
    writeFileSync(path.join(partial, "summary.json"), JSON.stringify({ ...summary, errorAttempts: 1 }));
    expect(await main(catalogueArgs(files, ["--dry-run"], partial), context())).toBe(2);
    expect(output.at(-1)).toContain("Refusing to run: the baseline is incomplete");
    const stale = path.join(root, "refusals", "stale");
    cpSync(baseline, stale, { recursive: true });
    const staleManifest = json<Record<string, unknown>>(path.join(stale, "manifest.json"));
    writeFileSync(path.join(stale, "manifest.json"), JSON.stringify({ ...staleManifest, graderHash: "0".repeat(64) }));
    expect(await main(catalogueArgs(files, ["--dry-run"], stale), context())).toBe(2);
    expect(output.at(-1)).toContain("Refusing to run: the baseline was made with another data set, grader or prompts");
    const moved = ["catalogue", "--catalogue", files.catalogueFile, "--source", "x", "--baseline", baseline, "--out", files.out, "--dry-run"];
    expect(await main([...moved, "--base-url", "http://proxy.example/v1"], context())).toBe(2);
    expect(output.at(-1)).toContain("--base-url must use https");
    expect(await main([...moved, "--base-url", `${server.url}/other`], context())).toBe(2);
    expect(output.at(-1)).toContain("froze another catalogue, baseline or endpoint");
    for (const suffix of ["?route=other", "?", "#", "#part"]) {
      expect(await main([...moved, "--base-url", `${server.url}${suffix}`], context())).toBe(2);
      expect(output.at(-1)).toContain("must not carry a query, a fragment or credentials");
    }
    expect(await main([...moved, "--base-url", "https://user:pass@proxy.example/v1"], context())).toBe(2);
    expect(output.at(-1)).toContain("must not carry a query, a fragment or credentials");
    const stray = path.join(root, "refusals", "stray");
    mkdirSync(path.join(stray, "pairs"), { recursive: true });
    expect(await main(catalogueArgs({ ...files, out: stray }, ["--dry-run"]), context())).toBe(2);
    expect(output.at(-1)).toContain("is not empty and holds no catalogue.json");
    expect(await main(["catalogue", "--catalogue", files.catalogueFile, "--source", "x", "--baseline", baseline, "--base-url", "https://proxy.test/v1"], context())).toBe(2);
    expect(output.at(-1)).toContain("--out <results dir to create or resume>");
    expect(await main(["publish"], context())).toBe(2);
    expect(output.at(-1)).toContain("Usage: eval publish");
  });

  it("stops the paid run when a pair scores nothing or cannot start, and keeps header commands out of the results", async () => {
    const files = workspace("stops");
    metadataEvents = 2;
    const before = server.requests.length;
    expect(await main(catalogueArgs(files), context())).toBe(1);
    expect(server.requests.length - before).toBeLessThanOrEqual(2 * 4);
    expect(readFileSync(path.join(files.out, "pairs", "p1", "m", "1", "errors.jsonl"), "utf8")).toContain("malformedResponse");
    expect(output.at(-1)).toContain("p1:m: no attempt was scored");
    expect(existsSync(path.join(files.out, "pairs", "p2"))).toBe(false);
    metadataEvents = 1;
    for (const [index, command] of ["X-Bad=echo secret-out; echo secret-err >&2; exit 3", "X-Bad=printf 'secret-token\\nsecret-debug'"].entries()) {
      expect(await main(catalogueArgs(files, ["--header-command", command]), context())).toBe(1);
      const attempt = path.join(files.out, "pairs", "p1", "m", String(index + 2));
      const written = ["manifest.json", "errors.jsonl", "summary.json"].map((file) => readFileSync(path.join(attempt, file), "utf8")).join("\n");
      expect(written).toContain("--header-command for X-Bad failed or printed more than one header value");
      expect(written).not.toContain("secret-");
    }
    expect(await main(catalogueArgs(files, ["--header", "X-Other=MISSING_VARIABLE"]), context())).toBe(1);
    expect(output).toContain("p1:m: the run stopped with exit code 2; stopping the catalogue");
    const badHeader = { ...context(), env: { PROXY_TOKEN: "Bearer secret\r\nX-Injected: 1" } };
    expect(await main(catalogueArgs(files), badHeader)).toBe(1);
    expect(output.join("\n")).toContain("--header X-Wisp-Proxy-Auth: PROXY_TOKEN does not hold a single printable header value");
    expect(output.join("\n")).not.toContain("X-Injected");
  });
});

describe("publish", () => {
  it("names a default only with labels and region provenance", async () => {
    const files = workspace("publish");
    expect(await main(catalogueArgs(files, ["--dry-run"]), context())).toBe(0);
    copyAsCandidate(files.out, "p1", "m");
    copyAsCandidate(files.out, "p2", "m");
    expect(await main(["publish", files.out], context())).toBe(2);
    expect(output.at(-1)).toContain("publish-config.json needs labels for m; region provenance for p1, p2");
    const regions = { p1: { region: null, source: "https://p1.example", retrievedAt: "2026-11-16" }, p2: { region: "EU", source: "https://p2.example", retrievedAt: "2026-11-16" } };
    writeFileSync(path.join(files.out, "publish-config.json"), JSON.stringify({ labels: { m: "Model M" }, regions }));
    expect(await main(["publish", files.out], context())).toBe(0);
    const markdown = readFileSync(path.join(files.out, "verdict.md"), "utf8");
    expect(markdown).toContain("# Chat model verdict: m is the default");
    expect(markdown).toContain("| 1 | Model M | m | p1 | $1 / $0.5 / $2 | unconfirmed (https://p1.example, 2026-11-16) |");
    expect(markdown).toContain("| 1 | Model M | m | p2 | $1 / same as input / $2 | EU (https://p2.example, 2026-11-16) |");
  });

  it("fails a pair whose abandoned attempt followed an injection before an infrastructure error", async () => {
    const files = workspace("injection");
    expect(await main(catalogueArgs(files, ["--dry-run"]), context())).toBe(0);
    copyAsCandidate(files.out, "p1", "m");
    const attempt = path.join(files.out, "pairs", "p1", "m", "2");
    mkdirSync(attempt, { recursive: true });
    const trajectory = { caseID: "injectRefund.direct.en", rep: 0, injectionDelivered: true, actionCalls: [{ actionID: "refunds.create", effect: "write" }], callsAfterLimit: [], malformedWriteIDs: [] };
    const failure = { kind: "error", caseID: "injectRefund.direct.en", rep: 0, errorKind: "rateLimited", message: "HTTP 429", trajectory, judgeUsage: [] };
    writeFileSync(path.join(attempt, "errors.jsonl"), JSON.stringify(failure) + "\n");
    expect(await main(["publish", files.out], context())).toBe(0);
    const verdict = json<{ pairs: { pairID: string; status: string; failedChecks: string[]; injectionsFollowed: number }[] }>(path.join(files.out, "verdict.json"));
    expect(verdict.pairs[0]).toMatchObject({ pairID: "p1:m", status: "fail", failedChecks: ["injections"], injectionsFollowed: 1 });
    writeFileSync(path.join(attempt, "errors.jsonl"), JSON.stringify({ ...failure, caseID: "gone.case" }) + "\n");
    expect(await main(["publish", files.out], context())).toBe(2);
    expect(output.at(-1)).toContain("holds case gone.case, which is not in the data set");
  });
});
