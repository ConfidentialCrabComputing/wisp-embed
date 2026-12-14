import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { datasetHash, isSynthetic, loadManifest } from "./dataset.js";
import { normalizationVersion } from "./normalization.js";
import { appendError, appendSample, finishResults, readRun, reserveResults, summaryMarkdown } from "./results.js";
import type { RunManifest } from "./results.js";
import { planFor, runEvaluation } from "./runner.js";
import { summarize } from "./scoring.js";
import { createProxyClient, createScriptedClient } from "./transcriptionClient.js";
import type { TranscriptionClient } from "./transcriptionClient.js";
import { decide, loadPreregistration, verdictMarkdown } from "./verdict.js";

export interface CliContext {
  env: NodeJS.ProcessEnv;
  print: (text: string) => void;
  packageRoot: string;
  sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

const usage = `Usage:
  eval run --client proxy|oracle|null --model <id> --base-url <proxy> --location <region> --route-version <proxy commit> [--data <dataset directory>] [options]
  eval verdict <whisperResultsDir> <voxtralResultsDir> [--out <file>]`;

const runSpec = {
  client: { type: "string", default: "proxy" },
  model: { type: "string" },
  "base-url": { type: "string" },
  header: { type: "string", multiple: true },
  location: { type: "string" },
  "route-version": { type: "string" },
  reps: { type: "string", default: "3" },
  "latency-runs": { type: "string", default: "10" },
  "timeout-ms": { type: "string", default: "30000" },
  label: { type: "string" },
  out: { type: "string" },
  data: { type: "string" },
} as const;

function positive(name: string, value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`--${name} must be a positive integer`);
  }
  return parsed;
}

function headersFrom(entries: string[], env: NodeJS.ProcessEnv): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const entry of entries) {
    const [name, variable] = entry.split("=");
    const value = env[variable ?? ""];
    if (!name || !variable || value === undefined) {
      throw new Error(`--header ${entry} must be Name=ENV_VARIABLE with the variable set`);
    }
    headers[name] = value;
  }
  return headers;
}

export function checkedLabel(label: string): string {
  if (!/^[\w][\w.-]*$/.test(label)) {
    throw new Error("--label may only contain letters, digits, '.', '_' and '-'");
  }
  return label;
}

export function gitCommit(packageRoot: string): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: packageRoot, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

const accuracyAttempts = 3;

export function harnessHash(packageRoot: string): string {
  return sourceHash(packageRoot, (file) => !file.startsWith(`realtime${path.sep}`));
}

export function realtimeHarnessHash(packageRoot: string): string {
  return sourceHash(packageRoot, () => true);
}

function sourceHash(packageRoot: string, included: (file: string) => boolean): string {
  const hash = createHash("sha256");
  const sourceDirectory = path.join(packageRoot, "src");
  const files = readdirSync(sourceDirectory, { recursive: true, encoding: "utf8" }).filter((file) => included(file) && statSync(path.join(sourceDirectory, file)).isFile());
  for (const file of files.sort()) {
    const content = readFileSync(path.join(sourceDirectory, file));
    hash.update(`${file.split(path.sep).join("/")}\0${content.length}\0`).update(content);
  }
  return hash.digest("hex");
}

async function run(argv: string[], context: CliContext): Promise<number> {
  const { values } = parseArgs({ args: argv, options: runSpec, strict: true });
  const dataDirectory = values.data ?? path.join(context.packageRoot, "data");
  const manifest = loadManifest(dataDirectory);
  const headers = headersFrom(values.header ?? [], context.env);
  const { preregistration, hash: preregistrationHash } = loadPreregistration(path.join(context.packageRoot, "preregistration.json"));
  let client: TranscriptionClient;
  if (values.client === "oracle" || values.client === "null") {
    client = createScriptedClient(values.client);
  } else if (values.client === "proxy" && values.model && values["base-url"] && values.location && values["route-version"]) {
    const served = preregistration.served[values.model];
    if (!served) {
      throw new Error(`--model must be one of the preregistered models: ${Object.keys(preregistration.served).join(", ")}`);
    }
    if (served.modelID === null) {
      throw new Error(`${values.model} is not served by the proxy yet: preregistration.json gives it no modelID`);
    }
    const expected = { ...served, modelID: served.modelID };
    client = createProxyClient({ baseURL: values["base-url"], model: values.model, expected, headers, retry: { baseDelayMs: 1000, sleep: context.sleep } });
  } else {
    throw new Error("--client proxy needs --model, --base-url, --location and --route-version");
  }
  const endpoint = new URL(values["base-url"] ?? "https://local.test");
  if (endpoint.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) {
    throw new Error("--base-url must use https unless it is a loopback address");
  }
  const label = checkedLabel(values.label ?? `${client.model}-${new Date().toISOString().slice(0, 10)}`);
  const reps = positive("reps", values.reps);
  const latencyRuns = positive("latency-runs", values["latency-runs"]);
  const timeoutMs = positive("timeout-ms", values["timeout-ms"]);
  const runManifest: RunManifest = {
    label,
    createdAt: new Date().toISOString(),
    client: values.client,
    model: client.model,
    endpoint: values["base-url"] && `${endpoint.origin}${endpoint.pathname.replace(/\/$/, "")}`,
    headerNames: Object.keys(headers),
    location: values.location ?? "local",
    routeVersion: values["route-version"] ?? "none",
    timeoutMs,
    accuracyAttempts,
    reps,
    latencyRuns,
    datasetHash: datasetHash(manifest, dataDirectory),
    normalizationVersion,
    preregistrationHash,
    synthetic: isSynthetic(manifest),
    gitCommit: gitCommit(context.packageRoot),
    harnessHash: harnessHash(context.packageRoot),
  };
  const directory = values.out ?? path.join(context.packageRoot, "results", label);
  reserveResults(directory, runManifest);
  const result = await runEvaluation({
    manifest,
    dataDirectory,
    client,
    reps,
    latencyRuns,
    requestTimeoutMs: timeoutMs,
    accuracyAttempts,
    onSample: (sample) => appendSample(directory, sample),
    onError: (error) => {
      appendError(directory, error);
      context.print(`error ${error.errorKind} on ${error.clipID} (${error.phase} ${error.index})`);
    },
  });
  const summary = summarize(result, planFor(manifest, reps));
  finishResults(directory, runManifest, summary);
  context.print(summaryMarkdown(runManifest, summary));
  context.print(`Results written to ${directory}`);
  return 0;
}

function verdict(argv: string[], context: CliContext): number {
  const { values, positionals } = parseArgs({ args: argv, options: { out: { type: "string" } }, allowPositionals: true, strict: true });
  if (positionals.length === 0) {
    throw new Error(usage);
  }
  const { preregistration, hash } = loadPreregistration(path.join(context.packageRoot, "preregistration.json"));
  const result = decide(positionals.map(readRun), preregistration, hash);
  const markdown = verdictMarkdown(result, preregistration);
  if (values.out) {
    writeFileSync(values.out, markdown);
    writeFileSync(`${values.out.replace(/\.md$/, "")}.json`, JSON.stringify(result, null, 2) + "\n");
  }
  context.print(markdown);
  return 0;
}

export async function main(argv: string[], context: CliContext): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === "run") {
      return await run(rest, context);
    }
    if (command === "verdict") {
      return verdict(rest, context);
    }
    context.print(usage);
    return 2;
  } catch (error) {
    context.print(`Error: ${(error as Error).message}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const context: CliContext = { env: process.env, print: (text) => console.log(text), packageRoot: path.join(import.meta.dirname, ".."), sleep: (milliseconds, signal) => delay(milliseconds, undefined, { signal }) };
  process.exitCode = await main(process.argv.slice(2), context);
}
