import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { newClerkOrganizationID } from "../../../../../packages/service/tests/helpers/api.js";
import type { Clip } from "../../dataset.js";
import { loadManifest } from "../../dataset.js";
import { decodeToPcm, pcmBytesPerSecond } from "../../realtime/pcm.js";
import { worktreeDirty } from "../../realtime/runtime.js";
import { buildLongFixture } from "../longFixture.js";
import type { ResultsContext } from "../results.js";
import { append, close, flagCount, flagMinutes, open, percentText, verdictText } from "../results.js";
import type { PageOutcome } from "./page.js";
import { judgeDuration, startTimes, summarizeStarts, wavFile } from "./stackMeasures.js";
import type { OpenedStack, StackProxy } from "./stackRun.js";
import { openStack } from "./stackRun.js";

export interface StackContext extends ResultsContext {
  env: NodeJS.ProcessEnv;
  decode: (file: string) => Promise<Buffer>;
  open: (proxy: StackProxy) => Promise<OpenedStack>;
  sleep: (milliseconds: number) => Promise<void>;
}

const usage = `Usage:
  release-stack smoke [--label <label>]
  release-stack cold [--label <label>] [--starts <n>]
  release-stack long-stack [--label <label>] [--minutes <n>]
  release-stack soak [--label <label>] [--minutes <n>]`;

const englishRoom = 16_384;
const clerkOrganizationIDPattern = /^org_[A-Za-z0-9]+$/;

function stackProxy(env: NodeJS.ProcessEnv): StackProxy {
  const url = env.PROXY_URL;
  const credential = env.PROXY_SERVICE_CREDENTIAL;
  if (!url || !credential) {
    throw new Error("Set PROXY_URL and PROXY_SERVICE_CREDENTIAL to the deployed wisp-proxy");
  }
  const proxy = { url: url.replace(/\/+$/, ""), credential };
  const clerkOrganizationID = env.CLERK_ORGANIZATION_ID;
  if (clerkOrganizationID && !clerkOrganizationIDPattern.test(clerkOrganizationID)) {
    throw new Error("Set CLERK_ORGANIZATION_ID to a Clerk organization ID: org_ followed by letters and digits");
  }
  const parsed = new URL(url);
  if (parsed.username || parsed.password || url.includes("?") || url.includes("#")) {
    throw new Error("Set PROXY_URL to a URL without a user name, password, query or fragment");
  }
  if (parsed.protocol === "http:" && parsed.hostname === "127.0.0.1") {
    return { ...proxy, attestation: "off", clerkOrganizationID: clerkOrganizationID || newClerkOrganizationID() };
  }
  if (!clerkOrganizationID) {
    throw new Error("Set CLERK_ORGANIZATION_ID to the Clerk organization wisp-proxy bills for the run");
  }
  return { ...proxy, attestation: "on", clerkOrganizationID };
}

async function englishClips(context: StackContext): Promise<{ clips: Clip[]; pcm: Buffer[] }> {
  const baseDirectory = path.join(context.packageRoot, "data");
  const clips = loadManifest(baseDirectory).clips.filter((clip) => clip.language === "en").sort((left, right) => left.clipID.localeCompare(right.clipID));
  return { clips, pcm: await Promise.all(clips.map((clip) => context.decode(path.join(baseDirectory, clip.file)))) };
}

function writeWav(pcm: Buffer): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "wisp-measure-")), "microphone.wav");
  writeFileSync(file, wavFile(pcm));
  return file;
}

function sparseSpeech(pcm: Buffer[], everySeconds: number): Buffer {
  const slot = everySeconds * pcmBytesPerSecond;
  return Buffer.concat(pcm.map((clip) => Buffer.concat([clip.subarray(0, slot), Buffer.alloc(Math.max(0, slot - clip.length))])));
}

function outcomeLine(outcome: PageOutcome): string {
  const result = outcome.result as { kind?: string; confirmed?: boolean; reason?: string; text?: string } | undefined;
  let reason = "";
  if (result?.reason) {
    reason = `, reason ${result.reason}`;
  }
  return `${result?.kind ?? outcome.finalState}, confirmed ${String(result?.confirmed ?? "—")}${reason}, ${Buffer.byteLength(result?.text ?? "", "utf8")} bytes of text`;
}

function handshakes(stack: OpenedStack): number {
  return stack.logs.filter((record) => "route" in record && record.route === "handshake").length;
}

async function withStack<T>(context: StackContext, proxy: StackProxy, work: (stack: OpenedStack) => Promise<T>): Promise<T> {
  const stack = await context.open(proxy);
  try {
    return await work(stack);
  } finally {
    await stack.close();
  }
}

async function smoke(argv: string[], context: StackContext): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { label: { type: "string" } }, strict: true });
  const proxy = stackProxy(context.env);
  const opened = open("stack-smoke", values.label, context, { route: "SDK → local service → wisp-proxy" });
  const { pcm } = await englishClips(context);
  const outcome = await withStack(context, proxy, async (stack) => {
    const browser = await stack.launch(writeWav(sparseSpeech(pcm.slice(0, 2), 6)));
    return stack.run(browser, { endUserID: "smoke", language: "en-US", roomBytes: englishRoom, speakMs: 10_000, resultWaitMs: 30_000 }, 120_000);
  });
  append(opened, "samples.jsonl", { times: startTimes(outcome), outcome });
  close(opened, { times: startTimes(outcome), outcome }, `# Full-stack smoke\n\n- ${outcomeLine(outcome)}\n- ${JSON.stringify(startTimes(outcome))}\n`, context);
  return 0;
}

async function cold(argv: string[], context: StackContext): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { label: { type: "string" }, starts: { type: "string" } }, strict: true });
  const startsFlag = flagCount(values.starts, "starts");
  const proxy = stackProxy(context.env);
  const opened = open("stack-cold", values.label, context, { route: "SDK → local service → wisp-proxy", note: "opportunistic cold starts: wisp-proxy's router cache is not reset" });
  const settings = opened.preregistration.coldStart;
  const starts = startsFlag ?? settings.starts;
  const { pcm } = await englishClips(context);
  const samples = await withStack(context, proxy, async (stack) => {
    const browser = await stack.launch(writeWav(sparseSpeech(pcm.slice(0, 1), 12)));
    const collected = [];
    for (let index = 0; index < starts; index += 1) {
      const startedAt = Date.now();
      const endUserID = `cold-${Math.floor(index / settings.startsPerEndUser)}`;
      try {
        const outcome = await stack.run(browser, { endUserID, language: "en", roomBytes: englishRoom, speakMs: 6_000, resultWaitMs: 30_000 }, 120_000);
        const times = startTimes(outcome);
        collected.push(times);
        append(opened, "samples.jsonl", { index, endUserID, utc: new Date(startedAt).toISOString(), times, outcome });
        let line = `accepted ${times.captureToAcceptMs} ms after capture, ${times.putToAcceptMs} ms after the PUT`;
        if (times.fellBack) {
          line = "clip";
        }
        context.print(`start ${index + 1}/${starts}: ${line}`);
      } catch (error) {
        append(opened, "errors.jsonl", { index, endUserID, utc: new Date(startedAt).toISOString(), message: String(error).slice(0, 300) });
      }
      if (index + 1 < starts) {
        await context.sleep(Math.max(0, settings.spacingSeconds * 1000 - (Date.now() - startedAt)));
      }
    }
    return collected;
  });
  const summary = { ...summarizeStarts(samples, starts, settings), preregistered: startsFlag === undefined };
  const lines = [
    "# Cold starts through the full stack",
    "",
    "Opportunistic: wisp-proxy's router cache and attestation are not reset between starts.",
    "",
    `- Preregistered count of starts: ${summary.preregistered}`,
    `- Starts: ${summary.starts} of ${starts}, failed: ${summary.failed}, fallbacks to clip: ${summary.fallbacks}, failed or fallen back: ${percentText(summary.fallbackRate)}, limit ${(settings.maxFallbackRate * 100).toFixed(0)}%: ${verdictText(summary.passes)}`,
    `- Capture to acceptance: p50 ${summary.captureToAccept.p50} ms, p95 ${summary.captureToAccept.p95} ms, max ${summary.captureToAccept.max} ms (budget ${settings.captureToAcceptMaxMs} ms)`,
    `- Start PUT to acceptance: p50 ${summary.putToAccept.p50} ms, p95 ${summary.putToAccept.p95} ms, max ${summary.putToAccept.max} ms (budget ${settings.putToAcceptMaxMs} ms)`,
    `- Accepted but over a budget: ${summary.acceptedOverBudget}; results not confirmed: ${summary.unconfirmed}`,
  ];
  close(opened, summary, lines.join("\n") + "\n", context);
  return 0;
}

async function longRun(command: "long-stack" | "soak", argv: string[], context: StackContext): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { label: { type: "string" }, minutes: { type: "string" } }, strict: true });
  const minutesFlag = flagMinutes(values.minutes);
  const proxy = stackProxy(context.env);
  const opened = open(`stack-${command}`, values.label, context, { route: "SDK → local service → wisp-proxy" });
  const settings = opened.preregistration.fullStack;
  let minutes = settings.longMinutes;
  if (command === "soak") {
    minutes = settings.soakMinutes;
  }
  minutes = minutesFlag ?? minutes;
  const { clips, pcm } = await englishClips(context);
  let microphone: Buffer;
  if (command === "soak") {
    microphone = sparseSpeech(pcm, settings.soakSpeechEverySeconds);
  } else {
    const fixture = await buildLongFixture({ language: "en", clips, pcmOf: async (clip) => pcm[clips.indexOf(clip)] ?? Buffer.alloc(0), targetReferenceBytes: opened.preregistration.long.targetReferenceBytes, silenceMs: opened.preregistration.long.silenceBetweenClipsMs, preferredReference: () => undefined });
    microphone = fixture.pcm;
  }
  const startedAt = new Date().toISOString();
  const { outcome, handshakeCount, mints } = await withStack(context, proxy, async (stack) => {
    const browser = await stack.launch(writeWav(microphone));
    const before = handshakes(stack);
    const ran = await stack.run(browser, { endUserID: command, language: "en", roomBytes: englishRoom, speakMs: minutes * 60_000, resultWaitMs: 60_000 }, minutes * 60_000 + 180_000);
    return { outcome: ran, handshakeCount: handshakes(stack) - before, mints: stack.mints() };
  });
  const times = startTimes(outcome);
  const stopAt = outcome.marks.find((mark) => mark.what === "stop")?.at ?? null;
  const endAt = outcome.marks.find((mark) => mark.what === "end")?.at ?? null;
  let capturedMinutes: number | null = null;
  if (times.captureAt !== null) {
    capturedMinutes = Math.round((((stopAt ?? endAt ?? times.captureAt) - times.captureAt) / 60_000) * 100) / 100;
  }
  const record = { utc: { startedAt, endedAt: new Date().toISOString() }, plannedMinutes: minutes, capturedMinutes, stoppedByEndUser: stopAt !== null, handshakes: handshakeCount, sessionTokensMinted: mints, times, partialChanges: outcome.partialChanges, partialBytes: outcome.partialBytes, outcome };
  append(opened, "samples.jsonl", record);
  const verdict = judgeDuration(record, opened.preregistration.coldStart);
  const preregistered = minutesFlag === undefined;
  const lines = [
    `# ${minutes}-minute dictation through the full stack (${command})`,
    "",
    `UTC window: ${record.utc.startedAt} to ${record.utc.endedAt}`,
    "",
    `Verdict: ${verdictText(verdict.passes)}; preregistered duration: ${preregistered}`,
    ...verdict.reasons.map((reason) => `- ${reason}`),
    "",
    `- Outcome: ${outcomeLine(outcome)}`,
    `- Captured: ${capturedMinutes} min; stopped by the End User: ${record.stoppedByEndUser}`,
    `- Acceptance ${times.captureToAcceptMs} ms after capture; partial text changed ${outcome.partialChanges} times, last ${outcome.partialBytes} bytes`,
    `- Channel handshakes during the run: ${handshakeCount}; Session Tokens minted: ${mints}`,
  ];
  close(opened, { verdict, preregistered, ...record }, lines.join("\n") + "\n", context);
  return 0;
}

export async function main(argv: string[], context: StackContext): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === "smoke") {
      return await smoke(rest, context);
    }
    if (command === "cold") {
      return await cold(rest, context);
    }
    if (command === "long-stack" || command === "soak") {
      return await longRun(command, rest, context);
    }
    context.print(usage);
    return 2;
  } catch (error) {
    context.print(`Error: ${(error as Error).message}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2), {
    env: process.env,
    print: (text) => console.log(text),
    packageRoot: path.join(import.meta.dirname, "..", "..", ".."),
    resultsRoot: path.join(import.meta.dirname, "..", "..", "..", "results"),
    runtime: { node: process.version, openssl: process.versions.openssl },
    dirty: worktreeDirty,
    decode: (file) => decodeToPcm(file),
    open: openStack,
    sleep: (milliseconds) => delay(milliseconds),
  });
}
