import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { checkedLabel } from "../cli.js";
import type { Clip } from "../dataset.js";
import { loadManifest } from "../dataset.js";
import type { Clock } from "../realtime/pcm.js";
import { decodeToPcm, pcmBytesPerSecond } from "../realtime/pcm.js";
import { tinfoilKey, worktreeDirty } from "../realtime/runtime.js";
import type { TinfoilConnection } from "../realtime/tinfoil.js";
import { classifyTinfoilError, connectTinfoil } from "../realtime/tinfoil.js";
import { runChunkComparison, summarizeChunks } from "./chunks.js";
import { buildLongFixture } from "./longFixture.js";
import type { LongFixture } from "./longFixture.js";
import { judgeLong, measureBurst, measureLong, measurePause, measureSoak, releaseChunkMs } from "./proxyMeasures.js";
import { loadReleasePreregistration } from "./preregistration.js";
import type { ProxyTarget } from "./proxyStream.js";
import { append, close, flagMinutes, open, percentText, verdictText, write } from "./results.js";

export interface ReleaseContext {
  env: NodeJS.ProcessEnv;
  print: (text: string) => void;
  packageRoot: string;
  resultsRoot: string;
  clock: Clock;
  runtime: { node: string; openssl: string };
  connect: (apiKey: string, model: string, routerRepo: string) => Promise<TinfoilConnection>;
  decode: (file: string) => Promise<Buffer>;
  dirty: (directory: string) => boolean;
}

const usage = `Usage:
  release chunks [--label <label>]
  release long [--label <label>] [--languages en,fr] [--parallel] [--short <chunks label>]
  release gateway [--label <label>]
  release soak-proxy [--label <label>] [--minutes <minutes>]`;

function proxyTarget(context: ReleaseContext, model: string): ProxyTarget {
  const { env } = context;
  const url = env.PROXY_URL;
  const credential = env.PROXY_SERVICE_CREDENTIAL;
  if (!url || !credential || !(url.startsWith("https://") || url.startsWith("http://127.0.0.1:"))) {
    throw new Error("Set PROXY_URL (https) and PROXY_SERVICE_CREDENTIAL to the deployed wisp-proxy");
  }
  const { routerRepo } = loadReleasePreregistration(context.packageRoot).preregistration;
  return { url: url.replace(/\/+$/, ""), authorization: `Bearer ${credential}`, model, routerRepo };
}

async function chunks(argv: string[], context: ReleaseContext): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { label: { type: "string" } }, strict: true });
  const apiKey = tinfoilKey(context.env, context.runtime.node, context.runtime.openssl);
  const baseDirectory = path.join(context.packageRoot, "data");
  const base = loadManifest(baseDirectory);
  const opened = open("chunks", values.label, context, { route: "tinfoil direct" });
  const connection = await context.connect(apiKey, opened.preregistration.model, opened.preregistration.routerRepo);
  try {
    write(opened, "verification.json", JSON.stringify({ verification: connection.verification, verifyMs: Math.round(connection.verifyMs) }, null, 2) + "\n");
    const runs = await runChunkComparison({
      base,
      baseDirectory,
      connection,
      decode: context.decode,
      classifyError: classifyTinfoilError,
      preregistration: opened.preregistration,
      clock: context.clock,
      onSample: (chunkMs, sample) => append(opened, `samples-${chunkMs}.jsonl`, sample),
      onError: (chunkMs, error) => {
        append(opened, `errors-${chunkMs}.jsonl`, error);
        context.print(`error ${error.errorKind} on ${error.clipID} at ${chunkMs} ms`);
      },
    });
    const { summaries, planned, verdict } = summarizeChunks(opened.preregistration, base, runs);
    const lines = [`# Chunk size: ${opened.preregistration.chunks.chunkMs.join(" ms vs ")} ms`, "", `Verdict for ${verdict.chunkMs} ms: ${verdictText(verdict.passes)}`, ...verdict.reasons.map((reason) => `- ${reason}`), "", "| Chunk | en | ru | de | fr | es | ja (CER) | end→done p50 / p95 | first delta p50 | failures |", "|---|---|---|---|---|---|---|---|---|---|"];
    for (const [chunkMs, summary] of summaries) {
      const rate = (language: string) => percentText(summary.languages[language]?.mean);
      lines.push(`| ${chunkMs} ms | ${rate("en")} | ${rate("ru")} | ${rate("de")} | ${rate("fr")} | ${rate("es")} | ${rate("ja")} | ${summary.latency.endToDone.p50} / ${summary.latency.endToDone.p95} ms | ${summary.latency.firstDelta.p50} ms | ${summary.failures.count} of ${planned} |`);
    }
    close(opened, { verdict, planned, summaries: Object.fromEntries(summaries) }, lines.join("\n") + "\n", context);
  } finally {
    await connection.close();
  }
  return 0;
}

function shortClipRates(resultsRoot: string, label: string): Map<string, number> {
  const rates = new Map<string, number>();
  const file = path.join(resultsRoot, checkedLabel(label), "summary.json");
  if (!existsSync(file)) {
    return rates;
  }
  const summary = JSON.parse(readFileSync(file, "utf8")) as { summaries?: Record<string, { languages: Record<string, { mean: number | null }> }> };
  for (const [language, scored] of Object.entries(summary.summaries?.[String(releaseChunkMs)]?.languages ?? {})) {
    if (scored.mean !== null) {
      rates.set(language, scored.mean);
    }
  }
  return rates;
}

function shortClipReferences(resultsRoot: string, label: string): Map<string, string> {
  const references = new Map<string, string>();
  const file = path.join(resultsRoot, checkedLabel(label), `samples-${releaseChunkMs}.jsonl`);
  if (!existsSync(file)) {
    return references;
  }
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    const sample = JSON.parse(line) as { clipID: string; normalizedReference?: string };
    if (sample.normalizedReference !== undefined) {
      references.set(sample.clipID, sample.normalizedReference);
    }
  }
  return references;
}

async function long(argv: string[], context: ReleaseContext): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { label: { type: "string" }, languages: { type: "string" }, parallel: { type: "boolean" }, short: { type: "string", default: "release-chunks" } }, strict: true });
  const baseDirectory = path.join(context.packageRoot, "data");
  const base = loadManifest(baseDirectory);
  const references = shortClipReferences(context.resultsRoot, values.short);
  const target = proxyTarget(context, "voxtral-mini-4b-realtime");
  const opened = open("long", values.label, context, { route: "wisp-proxy", proxyHost: new URL(target.url).host, parallel: values.parallel ?? false, preferredReferences: references.size });
  const { long: settings } = opened.preregistration;
  const languages = values.languages?.split(",") ?? settings.languages;
  const cache = new Map<string, Buffer>();
  const pcmOf = async (clip: Clip) => {
    let pcm = cache.get(clip.file);
    if (!pcm) {
      pcm = await context.decode(path.join(baseDirectory, clip.file));
      cache.set(clip.file, pcm);
    }
    return pcm;
  };
  const fixtures: LongFixture[] = [];
  for (const language of languages) {
    fixtures.push(await buildLongFixture({ language, clips: base.clips, pcmOf, targetReferenceBytes: settings.targetReferenceBytes, silenceMs: settings.silenceBetweenClipsMs, preferredReference: (clip) => references.get(clip.clipID) }));
  }
  for (const fixture of fixtures) {
    append(opened, "fixtures.jsonl", { language: fixture.language, sha256: fixture.sha256, durationMs: Math.round(fixture.durationMs), referenceBytes: fixture.referenceBytes, parts: fixture.parts.length });
  }
  const measure = async (fixture: LongFixture) => {
    context.print(`${fixture.language}: ${Math.round(fixture.durationMs / 60_000)} min, ${fixture.referenceBytes} bytes of reference`);
    const sample = await measureLong(target, fixture, opened.preregistration, context.clock);
    append(opened, "samples.jsonl", sample);
    context.print(`${fixture.language}: ${sample.outcome.kind} ${sample.metric} ${percentText(sample.errorRate)}, final ${sample.endToFinalMs} ms after the end`);
    return sample;
  };
  let samples;
  if (values.parallel) {
    samples = await Promise.all(fixtures.map(measure));
  } else {
    samples = [];
    for (const fixture of fixtures) {
      samples.push(await measure(fixture));
    }
  }
  let title = "# Long dictations through wisp-proxy";
  if (values.parallel) {
    title = `${title} (${fixtures.length} at once)`;
  }
  const verdict = judgeLong(samples, settings, shortClipRates(context.resultsRoot, values.short));
  const preregistered = values.languages === undefined && values.short === "release-chunks" && (!values.parallel || fixtures.length === settings.parallel);
  const lines = [title, "", "Looped synthetic clips: a soak test, not independent long-form accuracy.", "", `Verdict: ${verdictText(verdict.passes)}; preregistered languages, baseline and parallelism: ${preregistered}`, ...verdict.reasons.map((reason) => `- ${reason}`), "", "| Language | Audio | Reference | Outcome | Rate | Worst window | Final after end | Deltas | Headers / first delta before request end |", "|---|---|---|---|---|---|---|---|---|"];
  for (const sample of samples) {
    const worst = Math.max(...sample.windows.map((window) => window.errorRate ?? 0));
    lines.push(`| ${sample.language} | ${(sample.durationMs / 60_000).toFixed(1)} min | ${sample.referenceBytes} B | ${sample.outcome.kind} | ${sample.metric.toUpperCase()} ${percentText(sample.errorRate)} | ${percentText(worst)} | ${sample.endToFinalMs} ms | ${sample.deltas} | ${sample.headersBeforeRequestEnd} / ${sample.firstDeltaBeforeRequestEnd} |`);
  }
  close(opened, { verdict, preregistered, samples }, lines.join("\n") + "\n", context);
  return 0;
}

async function speechOf(context: ReleaseContext, language: string, seconds: number): Promise<Buffer> {
  const baseDirectory = path.join(context.packageRoot, "data");
  const clips = loadManifest(baseDirectory).clips.filter((clip) => clip.language === language).sort((left, right) => left.clipID.localeCompare(right.clipID));
  const parts: Buffer[] = [];
  let bytes = 0;
  for (let index = 0; bytes < seconds * pcmBytesPerSecond; index += 1) {
    const clip = clips[index % clips.length];
    if (!clip) {
      break;
    }
    const pcm = await context.decode(path.join(baseDirectory, clip.file));
    parts.push(pcm, Buffer.alloc(pcmBytesPerSecond));
    bytes += pcm.length + pcmBytesPerSecond;
  }
  return Buffer.concat(parts).subarray(0, seconds * pcmBytesPerSecond);
}

async function gateway(argv: string[], context: ReleaseContext): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { label: { type: "string" } }, strict: true });
  const target = proxyTarget(context, "voxtral-mini-4b-realtime");
  const opened = open("gateway", values.label, context, { route: "wisp-proxy", proxyHost: new URL(target.url).host });
  const speech = await speechOf(context, "en", 30);
  const lines = ["# Phala gateway and wisp-proxy deadlines", "", "| Case | Outcome | Headers before request end | First delta before request end | Final after end | Drains | Max write wait |", "|---|---|---|---|---|---|---|"];
  const results = [];
  for (const pauseMs of opened.preregistration.gateway.pausesMs) {
    const sample = await measurePause(target, speech, pauseMs, context.clock);
    append(opened, "samples.jsonl", { case: `pause ${pauseMs} ms`, ...sample });
    results.push({ case: `pause ${pauseMs} ms`, ...sample });
    let outcome: string = sample.outcome.kind;
    if (sample.outcome.kind === "error") {
      outcome = `error ${sample.outcome.code}`;
    }
    lines.push(`| paced 30 s, ${pauseMs / 1000} s pause in the middle | ${outcome} | ${sample.headersBeforeRequestEnd} | ${sample.firstDeltaBeforeRequestEnd} | ${sample.endToFinalMs} ms | ${sample.timings.drains} | ${Math.round(sample.timings.maxWriteWaitMs)} ms |`);
  }
  const burstSample = await measureBurst(target, await speechOf(context, "en", opened.preregistration.gateway.burstSeconds), context.clock);
  append(opened, "samples.jsonl", { case: "burst", ...burstSample });
  results.push({ case: "burst", ...burstSample });
  lines.push(`| ${opened.preregistration.gateway.burstSeconds} s sent at once | ${burstSample.outcome.kind} | ${burstSample.headersBeforeRequestEnd} | ${burstSample.firstDeltaBeforeRequestEnd} | ${burstSample.endToFinalMs} ms | ${burstSample.timings.drains} | ${Math.round(burstSample.timings.maxWriteWaitMs)} ms |`);
  close(opened, { results }, lines.join("\n") + "\n", context);
  return 0;
}

async function soakProxy(argv: string[], context: ReleaseContext): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { label: { type: "string" }, minutes: { type: "string" } }, strict: true });
  const minutesFlag = flagMinutes(values.minutes);
  const target = proxyTarget(context, "voxtral-mini-4b-realtime");
  const opened = open("soak-proxy", values.label, context, { route: "wisp-proxy", proxyHost: new URL(target.url).host });
  const minutes = minutesFlag ?? opened.preregistration.fullStack.soakMinutes;
  const baseDirectory = path.join(context.packageRoot, "data");
  const clips = loadManifest(baseDirectory).clips.filter((clip) => clip.language === "en").sort((left, right) => left.clipID.localeCompare(right.clipID));
  const pcm = await Promise.all(clips.map((clip) => context.decode(path.join(baseDirectory, clip.file))));
  const startedAt = new Date().toISOString();
  const sample = await measureSoak(target, pcm, minutes, opened.preregistration.fullStack.soakSpeechEverySeconds, context.clock);
  append(opened, "samples.jsonl", { startedAt, endedAt: new Date().toISOString(), ...sample });
  let outcome: string = sample.outcome.kind;
  if (sample.outcome.kind === "error") {
    outcome = `error ${sample.outcome.code}: ${sample.outcome.message}`;
  }
  if (sample.outcome.kind === "status") {
    outcome = `status ${sample.outcome.status}`;
  }
  const markdown = [`# ${minutes}-minute socket through wisp-proxy`, "", `UTC window: ${startedAt} to ${new Date().toISOString()}`, "", `- Outcome: ${outcome}`, `- Audio sent: ${sample.sentMinutes} of ${sample.plannedMinutes} min`, `- Text: ${sample.textBytes} bytes in ${sample.deltas} deltas`, `- Final after the end: ${sample.endToFinalMs} ms`, "", "The upstream close code is only in wisp-proxy's log; usage.cost is wisp-proxy's configured price, not Tinfoil's bill (wisp-proxy#75)."].join("\n") + "\n";
  close(opened, sample, markdown, context);
  return 0;
}

export async function main(argv: string[], context: ReleaseContext): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === "chunks") {
      return await chunks(rest, context);
    }
    if (command === "long") {
      return await long(rest, context);
    }
    if (command === "gateway") {
      return await gateway(rest, context);
    }
    if (command === "soak-proxy") {
      return await soakProxy(rest, context);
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
  process.exitCode = await main(process.argv.slice(2), {
    env: process.env,
    print: (text) => console.log(text),
    packageRoot: path.join(import.meta.dirname, "..", ".."),
    resultsRoot: path.join(import.meta.dirname, "..", "..", "results"),
    clock: { now, sleep: (milliseconds) => delay(milliseconds) },
    runtime: { node: process.version, openssl: process.versions.openssl },
    connect: (apiKey, model, routerRepo) => connectTinfoil({ apiKey, model, routerRepo, now }),
    decode: (file) => decodeToPcm(file),
    dirty: worktreeDirty,
  });
}
