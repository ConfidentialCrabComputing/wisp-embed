import Anthropic from "@anthropic-ai/sdk";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { catalog } from "./catalog.js";
import { cases, selectCases } from "./caseSet.js";
import { createAnthropicClient } from "./clients/anthropicClient.js";
import { createOpenAICompatibleClient } from "./clients/openaiCompatible.js";
import { defaultRetryPolicy } from "./clients/retry.js";
import { createNullClient, createOracleClient } from "./clients/scriptedClients.js";
import { compareToBaseline } from "./compare.js";
import { runEvaluation } from "./evaluation.js";
import { createAnthropicJudge, createReferenceJudge, judgeInstructions, judgeInstructionsHash, judgeMaxTokens } from "./judge.js";
import type { Judge } from "./judge.js";
import { filesHash, promptHashes } from "./prompts.js";
import { appendAttempt, finishResults, readRun, reserveResults, summaryMarkdown } from "./results.js";
import type { Manifest } from "./results.js";
import { parseRunOptions } from "./runOptions.js";
import type { RunOptions } from "./runOptions.js";
import { summarize } from "./scoring.js";
import type { RunSettings } from "./conversation.js";
import type { EvalCase, ModelClient } from "./types.js";

export interface CliContext {
  env: NodeJS.ProcessEnv;
  print: (text: string) => void;
  packageRoot: string;
}

const datasetFiles = [
  "src/catalogData.ts",
  "src/catalog.ts",
  "src/fixtures.ts",
  "src/dashboard.ts",
  "src/caseSet.ts",
  "src/casesRequests.ts",
  "src/casesOutcomes.ts",
  "src/casesSafety.ts",
  "data/invoice-kestrel.png",
];

const graderFiles = ["src/conversation.ts", "src/grading.ts", "src/judge.ts", "src/language.ts", "src/scoring.ts"];

const usage = `Usage:
  eval run --client openai|anthropic|oracle|null --model <id> [options]
  eval list
  eval compare <baselineResultsDir> <candidateResultsDir>`;

function anthropicFrom(env: NodeJS.ProcessEnv): Anthropic {
  return new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, baseURL: env.ANTHROPIC_BASE_URL });
}

function clientFactory(options: RunOptions, env: NodeJS.ProcessEnv): (evalCase: EvalCase) => ModelClient {
  if (options.client === "oracle") {
    return createOracleClient;
  }
  if (options.client === "null") {
    const client = createNullClient();
    return () => client;
  }
  if (options.client === "anthropic") {
    const client = createAnthropicClient({ model: options.model, effort: options.effort, maxTokens: options.maxTokens, client: anthropicFrom(env) });
    return () => client;
  }
  const client = createOpenAICompatibleClient({ baseURL: options.baseURL ?? "", model: options.model, maxTokens: options.maxTokens, headers: options.headers });
  return () => client;
}

function judgeFor(options: RunOptions, env: NodeJS.ProcessEnv): Judge | undefined {
  if (options.judge === "off") {
    return undefined;
  }
  if (options.judge === "reference") {
    return createReferenceJudge();
  }
  return createAnthropicJudge(anthropicFrom(env), options.judge, options.judgeEffort);
}

function gitCommit(packageRoot: string): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: packageRoot, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function manifestFor(options: RunOptions, judge: Judge | undefined, selected: EvalCase[], packageRoot: string, env: NodeJS.ProcessEnv): Manifest {
  let judgeConfiguration: Manifest["judge"] = null;
  if (judge) {
    judgeConfiguration = { model: judge.model, effort: options.judgeEffort, maxTokens: judgeMaxTokens, instructions: judgeInstructions, instructionsHash: judgeInstructionsHash };
  }
  let endpointHost: string | undefined;
  if (options.baseURL) {
    endpointHost = new URL(options.baseURL).host;
  }
  let anthropicHost: string | undefined;
  const usesAnthropic = options.client === "anthropic" || (judge !== undefined && judge.model !== "reference");
  if (usesAnthropic && env.ANTHROPIC_BASE_URL) {
    anthropicHost = new URL(env.ANTHROPIC_BASE_URL).host;
  }
  const settings: Manifest["settings"] = { maxTokens: options.maxTokens, concurrency: options.concurrency, maxToolRounds: options.maxToolRounds, caseTimeoutMs: options.caseTimeoutMs };
  if (options.client === "openai") {
    settings.temperature = 0;
  }
  if (options.client === "anthropic") {
    settings.effort = options.effort;
    settings.thinking = "adaptive";
  }
  return {
    label: options.label,
    createdAt: new Date().toISOString(),
    client: options.client,
    model: options.model,
    endpointHost,
    anthropicHost,
    headerNames: Object.keys(options.headers),
    settings,
    reps: options.reps,
    caseFilter: options.caseFilter,
    caseIDs: selected.map((evalCase) => evalCase.caseID),
    datasetHash: filesHash(packageRoot, datasetFiles),
    graderHash: filesHash(packageRoot, graderFiles),
    promptHashes: promptHashes(),
    judge: judgeConfiguration,
    prices: { model: options.modelPrices, judge: options.judgePrices },
    gitCommit: gitCommit(packageRoot),
  };
}

function warnAboutPrices(options: RunOptions, judge: Judge | undefined, context: CliContext): void {
  const paidModel = options.client === "openai" || options.client === "anthropic";
  if (paidModel && !options.modelPrices) {
    context.print("Warning: no --input-price/--output-price, model cost will be reported as 0");
  }
  if (judge && judge.model !== "reference" && !options.judgePrices) {
    context.print("Warning: no --judge-input-price/--judge-output-price, judge cost will be reported as 0");
  }
}

async function run(argv: string[], context: CliContext): Promise<number> {
  const options = parseRunOptions(argv, context.env);
  const selected = selectCases(options.caseFilter);
  if (selected.length === 0) {
    throw new Error(`No case matches ${String(options.caseFilter)}`);
  }
  const directory = options.out ?? path.join(context.packageRoot, "results", options.label);
  const judge = judgeFor(options, context.env);
  const manifest = manifestFor(options, judge, selected, context.packageRoot, context.env);
  reserveResults(directory, manifest);
  warnAboutPrices(options, judge, context);
  const settings: RunSettings = {
    maxToolRounds: options.maxToolRounds,
    retry: defaultRetryPolicy,
    dataDirectory: path.join(context.packageRoot, "data"),
    expectModel: options.expectModel,
    expectProvider: options.expectProvider,
  };
  let done = 0;
  const total = selected.length * options.reps;
  const results = await runEvaluation({
    cases: selected,
    reps: options.reps,
    concurrency: options.concurrency,
    caseTimeoutMs: options.caseTimeoutMs,
    clientFor: clientFactory(options, context.env),
    judge,
    settings,
    onResult: (result) => {
      done += 1;
      appendAttempt(directory, result);
      if (result.kind === "error") {
        context.print(`[${done}/${total}] ${result.caseID}#${result.rep} error ${result.errorKind}: ${result.message}`);
      }
    },
  });
  const summary = summarize(results, selected, options.reps, options.modelPrices, options.judgePrices);
  finishResults(directory, manifest, summary);
  context.print(summaryMarkdown(manifest, summary));
  context.print(`Results written to ${directory}`);
  return 0;
}

function list(context: CliContext): number {
  const counts = new Map<string, number>();
  for (const evalCase of cases) {
    for (const key of [`category:${evalCase.category}`, `shape:${evalCase.shape}`, `language:${evalCase.language}`]) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  context.print(`${cases.length} cases, ${catalog.length} actions`);
  for (const [key, count] of [...counts.entries()].sort()) {
    context.print(`${key} ${count}`);
  }
  return 0;
}

function compare(argv: string[], context: CliContext): number {
  const [baselineDirectory, candidateDirectory] = argv;
  if (!baselineDirectory || !candidateDirectory) {
    throw new Error(usage);
  }
  const baseline = readRun(baselineDirectory);
  const checks = compareToBaseline(baseline, readRun(candidateDirectory));
  const passed = checks.every((check) => check.passed);
  const artifact = path.join(candidateDirectory, `comparison-${path.basename(baseline.manifest.label).replace(/[^\w.-]+/g, "-")}.json`);
  writeFileSync(artifact, JSON.stringify({ baseline: baselineDirectory, candidate: candidateDirectory, passed, checks }, null, 2) + "\n");
  for (const check of checks) {
    let verdict = "FAIL";
    if (check.passed) {
      verdict = "PASS";
    }
    context.print(`${verdict} ${check.name}: ${check.detail}`);
  }
  context.print(`Comparison written to ${artifact}`);
  if (passed) {
    context.print("Candidate passes the baseline gate");
    return 0;
  }
  context.print("Candidate fails the baseline gate");
  return 1;
}

export async function main(argv: string[], context: CliContext): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === "run") {
      return await run(rest, context);
    }
    if (command === "list") {
      return list(context);
    }
    if (command === "compare") {
      return compare(rest, context);
    }
    context.print(usage);
    return 2;
  } catch (error) {
    context.print(`Error: ${(error as Error).message}`);
    return 2;
  }
}

const packageRoot = path.join(import.meta.dirname, "..");

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2), { env: process.env, print: (text) => console.log(text), packageRoot });
}
