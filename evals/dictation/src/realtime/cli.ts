import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { checkedLabel, gitCommit, realtimeHarnessHash } from "../cli.js";
import { datasetHash, isSynthetic, loadManifest } from "../dataset.js";
import { normalizationVersion } from "../normalization.js";
import { appendError, appendSample, reserveResults } from "../results.js";
import { loadExtraManifest } from "./extraDataset.js";
import type { Clock } from "./pcm.js";
import { decodeToPcm } from "./pcm.js";
import { loadRealtimePreregistration } from "./preregistration.js";
import { runProbe } from "./probe.js";
import { probeMarkdown, runMarkdown, verdictMarkdown } from "./report.js";
import { extraDatasetHash, plannedSessions, runRealtime } from "./run.js";
import { tinfoilKey, toolVersion, worktreeDirty } from "./runtime.js";
import { summarizeRealtime } from "./summary.js";
import { classifyTinfoilError, connectTinfoil, verifyEnclavePin } from "./tinfoil.js";
import type { TinfoilConnection } from "./tinfoil.js";
import { decideRealtime } from "./verdict.js";
import type { RealtimeManifest } from "./verdict.js";

export interface RealtimeContext {
  env: NodeJS.ProcessEnv;
  print: (text: string) => void;
  packageRoot: string;
  clock: Clock;
  runtime: { node: string; openssl: string };
  connect: (apiKey: string, model: string, routerRepo: string) => Promise<TinfoilConnection>;
  verifyWithPin: (host: string, repo: string) => Promise<void>;
  decode: (file: string) => Promise<Buffer>;
  dirty: (directory: string) => boolean;
}

const usage = `Usage:
  realtime probe [--label <label>] [--out <dir>]
  realtime run [--data <dataset directory>] [--extra <voices directory>] [--label <label>] [--out <dir>]
  realtime verdict <realtimeResultsDir> <whisperResultsDir> [--label <label>] [--out <dir>]`;

const probeClip = "en-1-sarah.webm";

function refuseExisting(directory: string): void {
  if (existsSync(directory)) {
    throw new Error(`${directory} already exists; results are never overwritten`);
  }
}

function reserveDirectory(directory: string): void {
  refuseExisting(directory);
  mkdirSync(path.dirname(directory), { recursive: true });
  mkdirSync(directory);
}

function labelOf(value: string | undefined, prefix: string): string {
  return checkedLabel(value ?? `${prefix}-${new Date().toISOString().slice(0, 19).replaceAll(":", "")}`);
}

function runtimeOf(context: RealtimeContext) {
  const tinfoil = JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "..", "node_modules", "tinfoil", "package.json"), "utf8")) as { version: string };
  return { node: context.runtime.node, openssl: context.runtime.openssl, tinfoil: tinfoil.version, ffmpeg: toolVersion("ffmpeg", ["-version"]) };
}

async function probe(argv: string[], context: RealtimeContext): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { label: { type: "string" }, out: { type: "string" } }, strict: true });
  const apiKey = tinfoilKey(context.env, context.runtime.node, context.runtime.openssl);
  const { preregistration } = loadRealtimePreregistration(path.join(context.packageRoot, "preregistration-realtime.json"));
  const label = labelOf(values.label, "probe");
  const directory = values.out ?? path.join(context.packageRoot, "results", label);
  const speech = await context.decode(path.join(context.packageRoot, "data", "clips", probeClip));
  refuseExisting(directory);
  let host = "inference.tinfoil.sh";
  const report = await runProbe(
    {
      connect: async (routerRepo) => {
        const connection = await context.connect(apiKey, preregistration.model, routerRepo);
        if (connection.verification.host !== "unknown") {
          host = connection.verification.host;
        }
        return connection;
      },
      verifyWithWrongPin: () => context.verifyWithPin(host, `${preregistration.routerRepo}-not-this-one`),
      classifyError: classifyTinfoilError,
      speech,
      clock: context.clock,
    },
    { model: preregistration.model, routerRepo: preregistration.routerRepo, chunkMs: preregistration.chunkMs, idleBoundMs: preregistration.missingFinalIdleMs, timeoutMs: preregistration.sessionMarginMs },
  );
  const runtime = runtimeOf(context);
  reserveDirectory(directory);
  writeFileSync(path.join(directory, "probe.json"), JSON.stringify({ label, createdAt: new Date().toISOString(), gitCommit: gitCommit(context.packageRoot), runtime, ...report }, null, 2) + "\n");
  const markdown = probeMarkdown(label, report, runtime);
  writeFileSync(path.join(directory, "probe.md"), markdown);
  context.print(markdown);
  return 0;
}

async function run(argv: string[], context: RealtimeContext): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { label: { type: "string" }, extra: { type: "string" }, out: { type: "string" }, data: { type: "string" } }, strict: true });
  if (context.dirty(context.packageRoot)) {
    throw new Error("Commit the harness first: a run records the commit it was made from");
  }
  const apiKey = tinfoilKey(context.env, context.runtime.node, context.runtime.openssl);
  const { preregistration, hash } = loadRealtimePreregistration(path.join(context.packageRoot, "preregistration-realtime.json"));
  const baseDirectory = values.data ?? path.join(context.packageRoot, "data");
  const base = loadManifest(baseDirectory);
  let extra: { manifest: ReturnType<typeof loadExtraManifest>; directory: string } | undefined;
  if (values.extra) {
    extra = { manifest: loadExtraManifest(values.extra), directory: values.extra };
  }
  const label = labelOf(values.label, "voxtral-realtime");
  const directory = values.out ?? path.join(context.packageRoot, "results", label);
  const planned = plannedSessions(base, extra?.manifest, preregistration);
  let extraHash: string | null = null;
  if (extra) {
    extraHash = extraDatasetHash(extra.manifest, extra.directory);
  }
  const measured: Omit<RealtimeManifest, "verification" | "verifyMs"> = {
    label,
    createdAt: new Date().toISOString(),
    model: preregistration.model,
    routerRepo: preregistration.routerRepo,
    chunkMs: preregistration.chunkMs,
    reps: preregistration.reps,
    latencyRuns: preregistration.latencyRuns,
    planned,
    latencyClips: base.latencyClipIDs.length,
    baseDatasetHash: datasetHash(base, baseDirectory),
    extraDatasetHash: extraHash,
    normalizationVersion,
    preregistrationHash: hash,
    harnessHash: realtimeHarnessHash(context.packageRoot),
    gitCommit: gitCommit(context.packageRoot),
    gitDirty: false,
    runtime: runtimeOf(context),
    synthetic: isSynthetic(base),
  };
  refuseExisting(directory);
  const connection = await context.connect(apiKey, preregistration.model, preregistration.routerRepo);
  const manifest: RealtimeManifest = { ...measured, verification: connection.verification, verifyMs: Math.round(connection.verifyMs) };
  try {
    reserveResults(directory, manifest);
    const result = await runRealtime({
      base,
      baseDirectory,
      extra,
      connection,
      decode: context.decode,
      classifyError: classifyTinfoilError,
      preregistration,
      clock: context.clock,
      onSample: (sample) => appendSample(directory, sample),
      onError: (error) => {
        appendError(directory, error);
        context.print(`error ${error.errorKind} on ${error.clipID} (${error.kind} ${error.index})`);
      },
    });
    const summary = summarizeRealtime(result.samples, result.errors, preregistration.reps, planned, preregistration.bands);
    writeFileSync(path.join(directory, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
    const markdown = runMarkdown(manifest, summary, preregistration.bands);
    writeFileSync(path.join(directory, "summary.md"), markdown);
    context.print(markdown);
    context.print(`Results written to ${directory}`);
  } finally {
    await connection.close();
  }
  return 0;
}

function verdict(argv: string[], context: RealtimeContext): number {
  const { values, positionals } = parseArgs({ args: argv, options: { label: { type: "string" }, out: { type: "string" } }, allowPositionals: true, strict: true });
  const [realtimeDirectory, comparatorDirectory] = positionals;
  if (!realtimeDirectory || !comparatorDirectory || positionals.length !== 2) {
    throw new Error(usage);
  }
  const { preregistration, hash } = loadRealtimePreregistration(path.join(context.packageRoot, "preregistration-realtime.json"));
  const result = decideRealtime(realtimeDirectory, comparatorDirectory, preregistration, hash);
  const label = labelOf(values.label, "realtime-verdict");
  const directory = values.out ?? path.join(context.packageRoot, "results", label);
  reserveDirectory(directory);
  const markdown = verdictMarkdown(result, preregistration, { realtime: path.basename(realtimeDirectory), comparator: path.basename(comparatorDirectory) });
  writeFileSync(path.join(directory, "verdict.json"), JSON.stringify({ label, createdAt: new Date().toISOString(), gitCommit: gitCommit(context.packageRoot), realtime: path.basename(realtimeDirectory), comparator: path.basename(comparatorDirectory), ...result }, null, 2) + "\n");
  writeFileSync(path.join(directory, "verdict.md"), markdown);
  context.print(markdown);
  return 0;
}

export async function main(argv: string[], context: RealtimeContext): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === "probe") {
      return await probe(rest, context);
    }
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
  const now = () => performance.now();
  const context: RealtimeContext = {
    env: process.env,
    print: (text) => console.log(text),
    packageRoot: path.join(import.meta.dirname, "..", ".."),
    clock: { now, sleep: (milliseconds) => delay(milliseconds) },
    runtime: { node: process.version, openssl: process.versions.openssl },
    connect: (apiKey, model, routerRepo) => connectTinfoil({ apiKey, model, routerRepo, now }),
    verifyWithPin: verifyEnclavePin,
    decode: (file) => decodeToPcm(file),
    dirty: worktreeDirty,
  };
  process.exitCode = await main(process.argv.slice(2), context);
}
