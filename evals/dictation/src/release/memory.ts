import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chunkBytes, realtimeDictationPath, realtimeEventsPath, realtimeStopPath, textMarginBytes } from "../../../../packages/protocol/src/realtimeDictation.js";
import { readSSE } from "../../../../packages/protocol/src/sse.js";
import { maxMessageBytes } from "../../../../packages/protocol/src/turn.js";
import { defaultChannelLimits } from "../../../../packages/service/src/channelRoutes.js";
import type { ServiceConfig } from "../../../../packages/service/src/config.js";
import { defaultStartRates } from "../../../../packages/service/src/realtimeStartLimits.js";
import { liveDictationBytes } from "../../../../packages/service/src/realtimeDictations.js";
import { maxHeldBytes } from "../../../../packages/service/src/realtimeStream.js";
import { smallUploadBytes } from "../../../../packages/service/src/tunnel.js";
import { createTestAssistant, createTestOrganization, testDocument } from "../../../../packages/service/tests/helpers/api.js";
import { startFakeProxy } from "../../../../packages/service/tests/helpers/fakeProxy.js";
import { mintSessionToken, serviceFetch } from "../../../../packages/service/tests/helpers/sealed.js";
import { createOrganizationLinker, serviceConfig } from "../../../../packages/service/tests/helpers/stack.js";
import type { OrganizationLinker } from "../../../../packages/service/tests/helpers/stack.js";
import { createHoldingRealtime } from "./holdingRealtime.js";
import type { HoldingRealtime } from "./holdingRealtime.js";
import type { ChildMemory } from "./memoryChild.js";
import { sendChunk } from "./memoryDriver.js";
import type { ChunkTarget, DriverOrder, DriverReport } from "./memoryDriver.js";
import { capacityOf, leastSquares, ledgerPoolSizeOf, organizationsFor, otherLimits, pool, textDeltas } from "./memoryFit.js";
import type { Capacity, Line, LimitRow, Point } from "./memoryFit.js";
import type { ReleaseRules } from "./preregistration.js";

const servicePackage = fileURLToPath(new URL("../../../../packages/service", import.meta.url));
const childEntry = fileURLToPath(new URL("../../../../packages/service/tests/helpers/childServiceMain.ts", import.meta.url));
const childPreload = pathToFileURL(fileURLToPath(new URL("./memoryChild.ts", import.meta.url))).href;
const serviceSource = fileURLToPath(new URL("../../../../packages/service/src/service.ts", import.meta.url));
const evalsPackage = fileURLToPath(new URL("../..", import.meta.url));
const driverEntry = fileURLToPath(new URL("./memoryDriver.ts", import.meta.url));

const language = "ru";
const roomBytes = maxMessageBytes;
const heldLimitChunks = Math.floor(maxHeldBytes / chunkBytes);
const heldMarginChunks = 40;
const maxLostShare = 0.05;
const absorbedSlackChunks = 5;
const heldChunks = heldLimitChunks - heldMarginChunks;
const keptChunks = 5;
const startsPerUnit = 2;
const calibrations = 3;
const unitConcurrency = 16;
const drivers = 4;
const waitMs = 15_000;
const settleMs = 1_000;

export interface MemorySample {
  repeat: number;
  ramp: number;
  organizations: number;
  keptResults: number;
  liveDictations: number;
  holding: number;
  refusals: Record<string, number>;
  failedBeforeMeasure: Record<string, number>;
  chunkStatuses: Record<string, number>;
  chunksSent: number;
  chunksRefused: number;
  holdSeconds: number;
  complete: boolean;
  memory: ChildMemory;
}

export interface Fit {
  all: Line;
  perRepeat: Line[];
}

export interface MemorySummary {
  preregistered: boolean;
  ramps: number[];
  repeats: number;
  language: string;
  roomBytes: number;
  heldChunksPerDictation: number;
  heldBytesPerDictation: number;
  unheldBytes: number;
  absorbedChunksPerRepeat: number[];
  textUnitsPerDictation: number;
  textBytesAsHeld: number;
  charged: { perLiveDictation: number; preregistered: number; keptResult: number; perUnit: number };
  fits: { rss: Fit; heapExternalArrayBuffers: Fit; heapExternal: Fit; openFiles: Fit };
  verdict: "pass" | "fail" | "incomplete";
  incompleteSamples: number;
  capacities: Capacity[];
  otherLimits: LimitRow[];
}

interface Assistant {
  serviceURL: string;
  assistantID: string;
  apiKey: string;
}

interface Unit {
  assistant: Assistant;
  token: string;
}

interface Watch {
  units: number;
  terminal: string | undefined;
}

interface Dictation {
  unit: Unit;
  dictationID: string;
  acceptanceID: string;
  watch: Watch;
  target: ChunkTarget;
}

interface MeasuredService {
  url: string;
  measure: () => Promise<ChildMemory>;
  kill: () => void;
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitUntil(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > until) {
      return false;
    }
    await pause(20);
  }
  return true;
}

function tally(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

/*
 * Runs the service in a child process started with --expose-gc and the
 * memory probe preloaded, so the harness's own memory is never counted;
 * measure() forces two full collections in the child and answers its
 * process.memoryUsage() and its count of open file descriptors.
 */
function startMeasuredService(config: ServiceConfig): Promise<MeasuredService> {
  const child = fork(childEntry, [JSON.stringify({ ...config, rootKey: Buffer.from(config.rootKey).toString("hex") })], {
    cwd: servicePackage,
    execArgv: ["--expose-gc", "--import", "tsx", "--import", childPreload],
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const waiting: { answer: (memory: ChildMemory) => void; fail: (error: Error) => void }[] = [];
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => {
      const error = new Error(`The measured service exited with ${code}`);
      reject(error);
      for (const pending of waiting.splice(0)) {
        pending.fail(error);
      }
    });
    child.on("message", (message: { url?: string; memory?: ChildMemory }) => {
      if (message.url) {
        resolve({
          url: message.url,
          measure: () =>
            new Promise((answer, fail) => {
              waiting.push({ answer, fail });
              child.send("measure");
            }),
          kill: () => child.kill("SIGKILL"),
        });
      }
      if (message.memory) {
        waiting.shift()?.answer(message.memory);
      }
    });
  });
}

function send(unit: Unit, path: string, method: string, body?: Uint8Array<ArrayBuffer> | string, contentType = "application/json"): Promise<Response> {
  return serviceFetch(`${unit.assistant.serviceURL}${path}`, { method, headers: { authorization: `Bearer ${unit.token}`, "content-type": contentType }, body });
}

async function createAssistant(serviceURL: string, linker: OrganizationLinker, name: string): Promise<Assistant> {
  const organization = await createTestOrganization(serviceURL, name);
  await linker.link(organization.organizationID);
  const assistant = await createTestAssistant(serviceURL, organization.apiKey.key, testDocument({ dictation: true, realtimeDictation: true }));
  return { serviceURL, assistantID: assistant.assistantID, apiKey: organization.apiKey.key };
}

async function unitOf(assistant: Assistant, endUserID: string): Promise<Unit> {
  const minted = await mintSessionToken({ serviceURL: assistant.serviceURL, apiKey: assistant.apiKey, assistantID: assistant.assistantID, endUserID });
  return { assistant, token: minted.token };
}

function watch(unit: Unit, dictationID: string, acceptanceID: string): Watch {
  const state: Watch = { units: 0, terminal: undefined };
  const read = async () => {
    const answer = await send(unit, realtimeEventsPath(unit.assistant.assistantID, dictationID, acceptanceID, 0), "GET");
    if (answer.status !== 200 || !answer.body) {
      state.terminal = `events ${answer.status}`;
      return;
    }
    for await (const event of readSSE(answer.body)) {
      const parsed = JSON.parse(event.data) as { type: string; offset?: number; text?: string; reason?: string };
      if (parsed.type === "partial") {
        state.units = (parsed.offset ?? 0) + (parsed.text ?? "").length;
      }
      if (parsed.type === "final") {
        state.units = (parsed.text ?? "").length;
        state.terminal = "final";
      }
      if (parsed.type === "failed") {
        state.terminal = `failed ${parsed.reason ?? ""}`;
      }
    }
    state.terminal ??= "streamEnded";
  };
  void read().catch(() => {
    state.terminal ??= "streamError";
  });
  return state;
}

async function start(unit: Unit): Promise<Dictation | string> {
  const dictationID = randomUUID();
  let answer: Response;
  try {
    answer = await send(unit, realtimeDictationPath(unit.assistant.assistantID, dictationID), "PUT", JSON.stringify({ language, roomBytes }));
  } catch (error) {
    return `channel ${(error as Error).message}`;
  }
  const body = (await answer.json().catch(() => ({ error: "unparsable" }))) as { acceptanceID?: string; error?: string };
  if (answer.status !== 200 || !body.acceptanceID) {
    return `${answer.status} ${body.error ?? "unknown"}`;
  }
  const { serviceURL, assistantID } = unit.assistant;
  const target = { serviceURL, assistantID, token: unit.token, dictationID, acceptanceID: body.acceptanceID };
  return { unit, dictationID, acceptanceID: body.acceptanceID, watch: watch(unit, dictationID, body.acceptanceID), target };
}

function chunk(dictation: Dictation, index: number): Promise<number> {
  return sendChunk(dictation.target, index).catch(() => 0);
}

function startDriver(): ChildProcess {
  return fork(driverEntry, [], { cwd: evalsPackage, execArgv: ["--import", "tsx"], stdio: ["ignore", "inherit", "inherit", "ipc"] });
}

/*
 * Sends chunks from to from + count - 1 of every live dictation, each
 * dictation's in order and one at a time, from several driver processes, so that every
 * dictation gets its held audio within the service's 10 seconds of waiting
 * audio even when one process could not seal requests fast enough.
 */
async function drive(processes: ChildProcess[], live: Dictation[], from: number, count: number): Promise<DriverReport> {
  const reports = await Promise.all(
    processes.map((driver, index) => {
      const targets = live.filter((_, position) => position % processes.length === index).map((dictation) => dictation.target);
      const order: DriverOrder = { targets, from, count };
      return new Promise<DriverReport>((resolve, reject) => {
        const exited = (code: number | null) => reject(new Error(`A chunk driver exited with ${code}`));
        driver.once("exit", exited);
        driver.once("message", (report: DriverReport) => {
          driver.off("exit", exited);
          resolve(report);
        });
        driver.send(order);
      });
    }),
  );
  const statuses: Record<string, number> = {};
  for (const report of reports) {
    for (const [status, count] of Object.entries(report.statuses)) {
      statuses[status] = (statuses[status] ?? 0) + count;
    }
  }
  return { sent: reports.reduce((sum, report) => sum + report.sent, 0), refused: reports.reduce((sum, report) => sum + report.refused, 0), statuses };
}

async function remove(unit: Unit, dictationID: string): Promise<boolean> {
  try {
    const answer = await send(unit, realtimeDictationPath(unit.assistant.assistantID, dictationID), "DELETE");
    await answer.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

async function keep(unit: Unit, textUnits: number): Promise<Dictation | string> {
  const dictation = await start(unit);
  if (typeof dictation === "string") {
    return dictation;
  }
  for (let index = 0; index < keptChunks; index += 1) {
    await chunk(dictation, index);
  }
  await waitUntil(() => dictation.watch.units >= textUnits || dictation.watch.terminal !== undefined, waitMs);
  const { assistantID } = unit.assistant;
  try {
    await (await send(unit, realtimeStopPath(assistantID, dictation.dictationID, dictation.acceptanceID), "PUT", JSON.stringify({ lastIndex: keptChunks - 1 }))).body?.cancel();
  } catch (error) {
    return `stop channel ${(error as Error).message}`;
  }
  await waitUntil(() => dictation.watch.terminal !== undefined, waitMs);
  return dictation;
}

async function calibrate(unit: Unit, holding: HoldingRealtime): Promise<number> {
  holding.mode = "hold";
  const dictation = await start(unit);
  if (typeof dictation === "string") {
    throw new Error(`The calibration start was refused: ${dictation}`);
  }
  let accepted = 0;
  while ((await chunk(dictation, accepted)) === 204) {
    accepted += 1;
  }
  await waitUntil(() => dictation.watch.terminal !== undefined, waitMs);
  await remove(unit, dictation.dictationID);
  if (dictation.watch.terminal !== "failed heldAudioFull") {
    throw new Error(`The calibration ended with ${dictation.watch.terminal ?? "no event"}, not heldAudioFull`);
  }
  return accepted - heldLimitChunks;
}

async function runRamp(service: MeasuredService, linker: OrganizationLinker, processes: ChildProcess[], holding: HoldingRealtime, repeat: number, ramp: number, absorbed: number, deltaUnits: number): Promise<MemorySample> {
  const organizations = organizationsFor(ramp, startsPerUnit, defaultStartRates.organization.burst);
  const assistants = await Promise.all(Array.from({ length: organizations }, (_, index) => createAssistant(service.url, linker, `memory-${repeat}-${ramp}-${index}`)));
  const units: Unit[] = [];
  await pool(ramp, unitConcurrency, async (index) => {
    units[index] = await unitOf(assistants[index % organizations] as Assistant, `memory-${repeat}-${ramp}-${index}-${randomUUID()}`);
  });
  const refusals: Record<string, number> = {};
  const kept: Dictation[] = [];
  const live: Dictation[] = [];
  holding.mode = "flow";
  await pool(ramp, unitConcurrency, async (index) => {
    const dictation = await keep(units[index] as Unit, deltaUnits);
    if (typeof dictation === "string") {
      return tally(refusals, `kept ${dictation}`);
    }
    if (dictation.watch.terminal !== "final") {
      return tally(refusals, `kept ended ${dictation.watch.terminal ?? "without event"}`);
    }
    kept.push(dictation);
  });
  holding.mode = "hold";
  let chunksSent = 0;
  let chunksRefused = 0;
  const sent = (status: number) => {
    chunksSent += 1;
    if (status !== 204) {
      chunksRefused += 1;
    }
  };
  await pool(ramp, unitConcurrency, async (index) => {
    const dictation = await start(units[index] as Unit);
    if (typeof dictation === "string") {
      return tally(refusals, `live ${dictation}`);
    }
    live.push(dictation);
    sent(await chunk(dictation, 0));
  });
  const flowing = await drive(processes, live, 1, absorbed - absorbedSlackChunks - 1);
  await waitUntil(() => live.every((dictation) => dictation.watch.units >= deltaUnits || dictation.watch.terminal !== undefined), waitMs);
  const holdStarted = Date.now();
  const held = await drive(processes, live, absorbed - absorbedSlackChunks, heldChunks + absorbedSlackChunks);
  chunksSent += flowing.sent + held.sent;
  chunksRefused += flowing.refused + held.refused;
  const holdSeconds = (Date.now() - holdStarted) / 1000;
  const memory = await service.measure();
  const failedBeforeMeasure: Record<string, number> = {};
  for (const dictation of live) {
    if (dictation.watch.terminal !== undefined) {
      tally(failedBeforeMeasure, dictation.watch.terminal);
    }
  }
  const stillHolding = live.filter((dictation) => dictation.watch.terminal === undefined).length;
  await pool(live.length + kept.length, unitConcurrency, async (index) => {
    const dictation = [...live, ...kept][index] as Dictation;
    if (!(await remove(dictation.unit, dictation.dictationID))) {
      tally(refusals, "remove channel");
    }
  });
  await pause(settleMs);
  const complete = kept.length === ramp && live.length === ramp && stillHolding >= ramp * (1 - maxLostShare);
  const chunkStatuses: Record<string, number> = {};
  for (const [status, count] of [...Object.entries(flowing.statuses), ...Object.entries(held.statuses)]) {
    chunkStatuses[status] = (chunkStatuses[status] ?? 0) + count;
  }
  return { repeat, ramp, organizations, keptResults: kept.length, liveDictations: live.length, holding: stillHolding, refusals, chunkStatuses, failedBeforeMeasure, chunksSent, chunksRefused, holdSeconds, complete, memory };
}

/*
 * Fits the slope over every sample and per repeat. A repeat whose ramps all
 * ended with the same number of holding dictations has no slope; its
 * samples are incomplete, so the verdict is already incomplete, and the fit
 * gives NaN instead of ending the run before its summary is written.
 */
function fitOf(samples: MemorySample[], value: (memory: ChildMemory) => number): Fit {
  const fitted = (chosen: MemorySample[]): Line => {
    const points: Point[] = chosen.map((sample) => ({ x: sample.holding, y: value(sample.memory) }));
    if (new Set(points.map((point) => point.x)).size < 2) {
      return { slope: Number.NaN, intercept: Number.NaN };
    }
    return leastSquares(points);
  };
  const repeats = [...new Set(samples.map((sample) => sample.repeat))];
  return { all: fitted(samples), perRepeat: repeats.map((repeat) => fitted(samples.filter((sample) => sample.repeat === repeat))) };
}

export interface MemoryOptions {
  rules: ReleaseRules;
  preregistered: boolean;
  onSample: (sample: MemorySample) => void;
  print: (text: string) => void;
}

/*
 * Measure 7 of #180. Each repeat starts a fresh service in a child process
 * behind a fake wisp-proxy, calibrates how many chunks the sockets absorb
 * before audio piles up in the service, then for each ramp N gives N End
 * Users one kept final result each and one worst-case live dictation each:
 * the room at the message cap, text just under the text cap as a two-byte
 * string, an open event stream and heldChunks chunks held in the service.
 * After each ramp it measures the child and ends every dictation.
 */
export async function runMemory(options: MemoryOptions): Promise<{ summary: MemorySummary; samples: MemorySample[] }> {
  const { memory: rules, token } = options.rules;
  const deltas = textDeltas(roomBytes, textMarginBytes);
  const deltaUnits = deltas.join("").length;
  const samples: MemorySample[] = [];
  const absorbedChunksPerRepeat: number[] = [];
  for (let repeat = 1; repeat <= rules.repeats; repeat += 1) {
    const fake = await startFakeProxy();
    const holding = createHoldingRealtime(deltas);
    fake.realtime.handle = holding.handle;
    let service: MeasuredService | undefined;
    const processes: ChildProcess[] = [];
    const linker = createOrganizationLinker();
    try {
      service = await startMeasuredService(serviceConfig(fake));
      processes.push(...Array.from({ length: drivers }, startDriver));
      const setup = await createAssistant(service.url, linker, `memory-${repeat}-setup`);
      const absorbedRuns: number[] = [];
      for (let run = 0; run < calibrations; run += 1) {
        absorbedRuns.push(await calibrate(await unitOf(setup, `calibration-${repeat}-${run}`), holding));
      }
      const absorbed = Math.min(...absorbedRuns);
      if (absorbed <= absorbedSlackChunks + 1) {
        throw new Error(`The sockets absorb only ${absorbed} chunks, too few to hold audio behind them`);
      }
      absorbedChunksPerRepeat.push(absorbed);
      options.print(`repeat ${repeat}: the sockets absorb ${absorbedRuns.join(", ")} chunks; each live dictation gets ${absorbed + heldChunks}`);
      await runRamp(service, linker, processes, holding, repeat, 1, absorbed, deltaUnits);
      for (const ramp of rules.ramps) {
        const sample = await runRamp(service, linker, processes, holding, repeat, ramp, absorbed, deltaUnits);
        samples.push(sample);
        options.onSample(sample);
        options.print(`repeat ${repeat} ramp ${ramp}: rss ${sample.memory.rss}, heapUsed ${sample.memory.heapUsed}, external ${sample.memory.external}, hold ${sample.holdSeconds.toFixed(1)} s, complete ${sample.complete}`);
      }
    } finally {
      processes.forEach((driver) => driver.kill());
      service?.kill();
      try {
        await fake.close();
      } finally {
        await linker.close();
      }
    }
  }
  const keptResult = deltaUnits * 2;
  const perLiveDictation = liveDictationBytes(roomBytes);
  const perUnit = perLiveDictation + keptResult;
  const fits = {
    rss: fitOf(samples, (memory) => memory.rss),
    heapExternalArrayBuffers: fitOf(samples, (memory) => memory.heapUsed + memory.external + memory.arrayBuffers),
    heapExternal: fitOf(samples, (memory) => memory.heapUsed + memory.external),
    openFiles: fitOf(samples, (memory) => memory.openFiles),
  };
  const incompleteSamples = samples.filter((sample) => !sample.complete).length;
  const unheldBytes = (heldLimitChunks - heldChunks) * chunkBytes;
  let verdict: MemorySummary["verdict"] = "fail";
  if (fits.rss.all.slope + unheldBytes <= perUnit && fits.heapExternal.all.slope + unheldBytes <= perUnit) {
    verdict = "pass";
  }
  if (incompleteSamples > 0) {
    verdict = "incomplete";
  }
  const summary: MemorySummary = {
    preregistered: options.preregistered,
    ramps: rules.ramps,
    repeats: rules.repeats,
    language,
    roomBytes,
    heldChunksPerDictation: heldChunks,
    heldBytesPerDictation: heldChunks * chunkBytes,
    unheldBytes,
    absorbedChunksPerRepeat,
    textUnitsPerDictation: deltaUnits,
    textBytesAsHeld: deltaUnits * 2,
    charged: { perLiveDictation, preregistered: rules.chargedBytesPerDictation, keptResult, perUnit },
    fits,
    verdict,
    incompleteSamples,
    capacities: rules.machineGigabytes.map((gigabytes) => capacityOf(gigabytes, perLiveDictation)),
    otherLimits: otherLimits({
      startRates: defaultStartRates,
      maxOpenResponses: defaultChannelLimits.maxOpenResponses,
      maxSmallPendingUploads: defaultChannelLimits.maxSmallPendingUploads,
      smallUploadBytes,
      ledgerPoolSize: ledgerPoolSizeOf(readFileSync(serviceSource, "utf8")),
      catchUpInFlight: token.catchUpInFlight,
    }),
  };
  return { summary, samples };
}

function mebibytes(bytes: number): string {
  return `${(bytes / 2 ** 20).toFixed(1)} MiB`;
}

function bytes(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function fitRow(name: string, fit: Fit, summary: MemorySummary): string {
  const perRepeat = fit.perRepeat.map((line) => bytes(line.slope)).join(", ");
  const atCap = fit.all.slope + summary.unheldBytes;
  return `| ${name} | ${bytes(fit.all.slope)} | ${perRepeat} | ${mebibytes(fit.all.intercept)} | ${bytes(atCap)} | ${(atCap / summary.charged.perUnit).toFixed(3)} |`;
}

export function memoryMarkdown(label: string, summary: MemorySummary, samples: MemorySample[]): string {
  const { charged, fits } = summary;
  const sampleRows = samples.map(
    (sample) =>
      `| ${sample.repeat} | ${sample.ramp} | ${sample.organizations} | ${sample.liveDictations} | ${sample.holding} | ${sample.keptResults} | ${mebibytes(sample.memory.rss)} | ${mebibytes(sample.memory.heapUsed)} | ${mebibytes(sample.memory.external)} | ${mebibytes(sample.memory.arrayBuffers)} | ${sample.memory.openFiles} | ${sample.holdSeconds.toFixed(1)} s | ${sample.complete} |`,
  );
  const capacityRows = summary.capacities.map((capacity) => `| ${capacity.machineGigabytes} GiB | ${mebibytes(capacity.shareBytes)} | ${capacity.perService} | ${mebibytes(capacity.partBytes)} | ${capacity.perOrganization} |`);
  const limitRows = summary.otherLimits.map((limit) => `| ${limit.name} | ${limit.value} | ${limit.dictations ?? "n/a"} | ${limit.note} |`);
  let preregistered = "";
  if (!summary.preregistered) {
    preregistered = "**Not the preregistered ramps or repeats: a smoke run, not a release measure.**\n\n";
  }
  return [
    `# ${label}: realtime dictation memory (#180, measure 7)`,
    "",
    preregistered + `Verdict: **${summary.verdict}**. Each unit is one End User with one worst-case live dictation and one kept final result. The fit counts the live dictations still holding their audio at the measure; a ramp that lost more than 5% of them before the measure makes the run incomplete.`,
    "",
    `- Live dictation: room ${summary.roomBytes} bytes, language ${summary.language}, text of ${summary.textUnitsPerDictation} UTF-16 code units held as a two-byte string (${summary.textBytesAsHeld} bytes), ${summary.heldChunksPerDictation} chunks held in the service (${summary.heldBytesPerDictation} bytes) after the chunks the sockets absorb (${summary.absorbedChunksPerRepeat.join(", ")} per repeat), one open event stream.`,
    `- Kept final result: the same text, charged ${charged.keptResult} bytes.`,
    `- Charged per live dictation by the code: ${charged.perLiveDictation} bytes (preregistered: ${charged.preregistered}); per unit: ${charged.perUnit} bytes.`,
    "",
    "| Measure | Slope (bytes per unit) | Per repeat | Intercept | Slope at the held-audio cap | At cap / charge per unit |",
    "|---|---|---|---|---|---|",
    fitRow("rss", fits.rss, summary),
    fitRow("heapUsed + external", fits.heapExternal, summary),
    fitRow("heapUsed + external + arrayBuffers", fits.heapExternalArrayBuffers, summary),
    `| open files | ${fits.openFiles.all.slope.toFixed(2)} per unit | ${fits.openFiles.perRepeat.map((line) => line.slope.toFixed(2)).join(", ")} | ${fits.openFiles.all.intercept.toFixed(0)} | | |`,
    "",
    `The slope at the held-audio cap adds the ${summary.unheldBytes} bytes that each live dictation holds below the 960 KB cap, a margin so that one chunk too many never ends it. The verdict passes when rss and heapUsed + external at the cap are both at or below the charge per unit.`,
    "",
    "arrayBuffers is part of external in Node, so heapUsed + external + arrayBuffers counts array buffers twice; it is shown because #180 asks for it, not used for the verdict.",
    "",
    "Open files count every socket of the child, including the harness's keep-alive connections, whose number follows the harness's concurrency rather than the number of dictations.",
    "",
    "| Repeat | Ramp | Organizations | Live | Holding | Kept | rss | heapUsed | external | arrayBuffers | Open files | Hold phase | Complete |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...sampleRows,
    "",
    `## Published capacity at ${charged.perLiveDictation} bytes per live dictation`,
    "",
    "| Machine | Share (a quarter) | Per service | Part (an eighth of the share) | Per Organization |",
    "|---|---|---|---|---|",
    ...capacityRows,
    "",
    "## Other limits that can bind first",
    "",
    "| Limit | Value | Dictations | Note |",
    "|---|---|---|---|",
    ...limitRows,
    "",
  ].join("\n");
}
