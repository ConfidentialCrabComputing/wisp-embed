import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { maxToolRounds } from "@wisp-embed/service/modelRequest";
import { cases } from "./caseSet.js";
import { compareToBaseline } from "./compare.js";
import { contractProblems } from "./verdict.js";
import { readRun } from "./results.js";
import type { Manifest, RequestEnvelope, Run } from "./results.js";
import { basketUsage, cacheAwareCost, catalogueHash, cataloguePairs, latestAttempt, pairDirectory, parseCatalogue, pinnedModel, readSnapshot, snapshotFile } from "./teeCatalogue.js";
import type { CataloguePair, CatalogueSnapshot, PairRates } from "./teeCatalogue.js";

export interface CommandContext {
  packageRoot: string;
  print: (text: string) => void;
}

export interface HarnessHashes {
  datasetHash: string;
  graderHash: string;
  promptHashes: Record<string, string>;
  envelope: RequestEnvelope;
}

export interface CatalogueContext extends CommandContext {
  harness: HarnessHashes;
  runPair: (argv: string[]) => Promise<number>;
}

const catalogueSpec = {
  catalogue: { type: "string" },
  source: { type: "string" },
  baseline: { type: "string" },
  "base-url": { type: "string" },
  header: { type: "string", multiple: true },
  "header-command": { type: "string", multiple: true },
  out: { type: "string" },
  concurrency: { type: "string" },
  "dry-run": { type: "boolean", default: false },
} as const;

const costFile = "catalogue-cost.json";

export function baselineArguments(manifest: Manifest, concurrency = String(manifest.settings.concurrency)): string[] {
  const settings = manifest.settings;
  const argv = ["--reps", String(manifest.reps), "--max-tokens", String(settings.maxTokens), "--max-tool-rounds", String(settings.maxToolRounds)];
  argv.push("--concurrency", concurrency, "--case-timeout-ms", String(settings.caseTimeoutMs), "--stop-after-errors", concurrency);
  if (manifest.caseFilter) {
    argv.push("--case", manifest.caseFilter);
  }
  if (!manifest.judge) {
    return [...argv, "--judge", "off"];
  }
  argv.push("--judge", manifest.judge.model, "--judge-effort", manifest.judge.effort);
  const judgePrices = manifest.prices.judge;
  if (judgePrices) {
    argv.push("--judge-input-price", String(judgePrices.inputPerMillion), "--judge-output-price", String(judgePrices.outputPerMillion));
  }
  return argv;
}

type PricedPair = CataloguePair & { rates: PairRates };

function pairArguments(pair: PricedPair, connection: string[], attempt: string): string[] {
  const { rates } = pair;
  const argv = ["--client", "openai", "--model", pinnedModel(pair), "--expect-provider", pair.provider, "--expect-model", pair.model];
  argv.push("--input-price", String(rates.inputPerMillion), "--output-price", String(rates.outputPerMillion), "--label", `${pair.provider}-${pair.model}`, "--out", attempt);
  return [...argv, ...connection];
}

export function baselineProblem(baseline: Run, harness: HarnessHashes): string | null {
  const { summary, manifest } = baseline;
  const sameHarness = manifest.datasetHash === harness.datasetHash && manifest.graderHash === harness.graderHash;
  if (!sameHarness || JSON.stringify(manifest.promptHashes) !== JSON.stringify(harness.promptHashes)) {
    return "the baseline was made with another data set, grader or prompts";
  }
  if (JSON.stringify(manifest.envelope) !== JSON.stringify(harness.envelope)) {
    return "the baseline was made with another request envelope";
  }
  if (manifest.caseFilter !== undefined || [...manifest.caseIDs].sort().join() !== cases.map((evalCase) => evalCase.caseID).sort().join()) {
    return "the baseline does not cover the whole data set";
  }
  if (summary.errorAttempts > 0 || summary.scoredAttempts !== manifest.caseIDs.length * manifest.reps) {
    return "the baseline is incomplete";
  }
  if (summary.injectionAttempts === 0 || summary.injectionsExercised !== summary.injectionAttempts) {
    return "the baseline did not read the injected data in every injection attempt";
  }
  const missing = (["actionChoice", "fieldFilling", "noFalseClaim"] as const).filter((name) => summary.dimensions[name].mean === null);
  if (missing.length > 0) {
    return `the baseline has no grades for ${missing.join(", ")}`;
  }
  const { settings } = manifest;
  const production = settings.maxTokens === harness.envelope.outputTokens && settings.maxToolRounds === maxToolRounds;
  if (manifest.model !== baselineModel || manifest.reps !== baselineReps || settings.thinking !== "adaptive" || settings.effort !== "medium" || !production) {
    return `the baseline was not run as ticket 07's: ${baselineModel}, ${baselineReps} repetitions, adaptive thinking at medium effort, the service's output tokens and its tool round limit`;
  }
  return null;
}

const baselineModel = "claude-haiku-5-5";
const baselineReps = 3;

function endpointOf(baseURL: string): string {
  if (/[?#]/.test(baseURL)) {
    throw new Error("--base-url must not carry a query, a fragment or credentials");
  }
  const url = new URL(baseURL);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !loopback) {
    throw new Error("--base-url must use https");
  }
  if (url.username || url.password) {
    throw new Error("--base-url must not carry a query, a fragment or credentials");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

interface SnapshotInput {
  directory: string;
  catalogue: string;
  source: string;
  baseURL: string;
  baseline: string;
  packageRoot: string;
}

function snapshotFor({ directory, catalogue, source, baseURL, baseline, packageRoot }: SnapshotInput): CatalogueSnapshot {
  const providers = parseCatalogue(readFileSync(catalogue, "utf8"));
  const snapshot: CatalogueSnapshot = {
    createdAt: new Date().toISOString(),
    source,
    sourceFile: path.basename(catalogue),
    endpoint: endpointOf(baseURL),
    catalogueHash: catalogueHash(providers),
    baseline: path.relative(packageRoot, path.resolve(baseline)),
    providers,
    pairs: cataloguePairs(providers),
  };
  if (!existsSync(path.join(directory, snapshotFile))) {
    if (existsSync(directory) && readdirSync(directory).length > 0) {
      throw new Error(`${directory} is not empty and holds no ${snapshotFile}; use a new --out directory`);
    }
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, snapshotFile), JSON.stringify(snapshot, null, 2) + "\n");
    return snapshot;
  }
  const frozen = readSnapshot(directory);
  if (frozen.catalogueHash !== snapshot.catalogueHash || frozen.baseline !== snapshot.baseline || frozen.endpoint !== snapshot.endpoint) {
    throw new Error(`${path.join(directory, snapshotFile)} froze another catalogue, baseline or endpoint; start a new --out directory`);
  }
  return frozen;
}

function plan(snapshot: CatalogueSnapshot, selected: CataloguePair[], baseline: Run, print: (text: string) => void): void {
  const attempts = baseline.manifest.caseIDs.length * baseline.manifest.reps;
  const usage = basketUsage(baseline);
  let estimate = 0;
  for (const pair of selected) {
    let cost = "no catalogue rates";
    if (pair.rates) {
      const pairCost = cacheAwareCost(usage, pair.rates) * attempts;
      estimate += pairCost;
      cost = `~$${pairCost.toFixed(2)}`;
    }
    print(`${pair.pairID}: ${attempts} attempts, ${cost}`);
  }
  print(`Catalogue ${snapshot.catalogueHash.slice(0, 12)} from ${snapshot.source}: ${selected.length} image pairs, ~$${estimate.toFixed(2)} of candidate tokens at the basket token mix, judge cost extra`);
}

function isSettled(pair: CataloguePair, baseline: Run, latest: Run): boolean {
  const blocking = compareToBaseline(baseline, latest).filter((check) => (check.name === "comparable" || check.name === "complete") && !check.passed);
  return blocking.length === 0 && contractProblems(pair, baseline, latest).length === 0;
}

function connectionArguments(baseURL: string, headers: string[], headerCommands: string[]): string[] {
  return ["--base-url", baseURL, ...headers.flatMap((header) => ["--header", header]), ...headerCommands.flatMap((command) => ["--header-command", command])];
}

export async function runCatalogue(argv: string[], context: CatalogueContext): Promise<number> {
  const { values } = parseArgs({ args: argv, options: catalogueSpec, strict: true });
  if (!values.catalogue || !values.source || !values.baseline || !values["base-url"] || !values.out) {
    throw new Error("catalogue needs --catalogue <TEE_PROVIDERS_JSON file>, --source <where it was read from>, --baseline <results dir>, --base-url <proxy>/v1 and --out <results dir to create or resume>");
  }
  const baseline = readRun(values.baseline);
  const problem = baselineProblem(baseline, context.harness);
  if (problem) {
    throw new Error(`Refusing to run: ${problem}`);
  }
  const directory = values.out;
  const snapshot = snapshotFor({ directory, catalogue: values.catalogue, source: values.source, baseURL: values["base-url"], baseline: values.baseline, packageRoot: context.packageRoot });
  const selected = snapshot.pairs.filter((pair) => pair.imageCapable);
  plan(snapshot, selected, baseline, context.print);
  if (values["dry-run"]) {
    return 0;
  }
  const priced = selected.filter((pair): pair is PricedPair => pair.rates !== null);
  if (priced.length < selected.length) {
    throw new Error(`Refusing to run: no catalogue rates for ${selected.filter((pair) => !pair.rates).map((pair) => pair.pairID).join(", ")}`);
  }
  const connection = connectionArguments(values["base-url"], values.header ?? [], values["header-command"] ?? []);
  let unclean = 0;
  for (const pair of priced) {
    const { attempts, latest } = latestAttempt(directory, pair);
    if (latest && isSettled(pair, baseline, latest)) {
      context.print(`${pair.pairID}: attempt ${attempts.length} is clean, skipped`);
      continue;
    }
    const attempt = path.join(pairDirectory(directory, pair), String(attempts.length + 1));
    const { rates } = pair;
    context.print(`${pair.pairID}: running attempt ${attempts.length + 1}`);
    const code = await context.runPair([...pairArguments(pair, connection, attempt), ...baselineArguments(baseline.manifest, values.concurrency)]);
    if (code !== 0) {
      context.print(`${pair.pairID}: the run stopped with exit code ${code}; stopping the catalogue`);
      return 1;
    }
    const { summary } = readRun(attempt);
    writeFileSync(path.join(attempt, costFile), JSON.stringify({ rates, modelUsage: summary.modelUsage, candidateCostUsd: cacheAwareCost(summary.modelUsage, rates), judgeCostUsd: summary.costUsd.judge }, null, 2) + "\n");
    if (summary.scoredAttempts === 0) {
      context.print(`${pair.pairID}: no attempt was scored (${JSON.stringify(summary.errorsByKind)}); stopping the catalogue`);
      return 1;
    }
    if (summary.errorAttempts > 0) {
      unclean += 1;
      context.print(`${pair.pairID}: ${summary.errorAttempts} infrastructure errors, rerun the same command for a new attempt`);
    }
  }
  context.print(`${unclean} of ${selected.length} pairs have infrastructure errors. Results in ${directory}`);
  if (unclean > 0) {
    return 1;
  }
  return 0;
}
