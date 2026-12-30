import { randomUUID } from "node:crypto";
import type { RealtimeRefusal } from "@usewisp/embed-protocol/realtimeDictation";
import type { TranscriptionModel } from "./config.js";
import type { LedgerConnections } from "./ledgerConnections.js";
import type { ProxySettings } from "./modelStream.js";
import { withAllowance } from "./realtimeAllowance.js";
import { createDictationLedger } from "./realtimeLedger.js";
import type { LedgerCorrections } from "./realtimeLedger.js";
import type { RealtimeMemory } from "./realtimeMemory.js";
import { createPlaces, ownerOf } from "./realtimeOwner.js";
import type { AssistantVersion, OrganizationLink, RealtimeAccess, RealtimeEntry, RealtimeOwner, RealtimeStartRequest, StartAnswer } from "./realtimeOwner.js";
import { createCallAccess } from "./realtimeCalls.js";
import { createMarks } from "./realtimeMarks.js";
import { openRealtime } from "./realtimeProxy.js";
import { maxHeldBytes, startRealtimeStream } from "./realtimeStream.js";
import type { RealtimeStream, StreamEnd } from "./realtimeStream.js";

export interface RealtimeDependencies {
  proxy: ProxySettings & { liveStreamTrusted: () => boolean };
  model: TranscriptionModel;
  ledger: LedgerConnections;
  corrections: LedgerCorrections;
  memory: (onEvict: (key: string) => void) => RealtimeMemory;
  takeStart: (organizationID: string, place: string) => number | undefined;
  takePublicStart: (organizationID: string, assistantID: string) => number | undefined;
  takePublicClip: (organizationID: string, assistantID: string) => number | undefined;
  now?: () => number;
  openingMs?: number;
}

const tickMs = 250;
const defaultOpeningMs = 40_000;
const shutdownWaitMs = 10_000;
const noAccess: RealtimeAccess = { origins: [], assistantUpdatedAt: "", dictationSecondsPerDay: undefined };

const liveDictationOverheadBytes = 707_232;

function isPublic(assistant: AssistantVersion): boolean {
  return assistant.document.access === "noBackend";
}

function accessOf(assistant: AssistantVersion): RealtimeAccess {
  return { origins: assistant.document.allowedOrigins, assistantUpdatedAt: assistant.updatedAt, dictationSecondsPerDay: assistant.document.limits.dictationSecondsPerDay };
}

/*
 * The memory one live dictation counts against the realtime share: its room
 * in UTF-16, the 960 KB of audio it may hold, and the streams, sockets and
 * buffers that the release measures of #180 found around it, 1.7 MB at the
 * largest room.
 */
export function liveDictationBytes(roomBytes: number): number {
  return roomBytes * 2 + maxHeldBytes + liveDictationOverheadBytes;
}

/*
 * Every realtime dictation of this process (ADR 0005, Start and State): one
 * place per End User shared with clip dictation, an opening shared by
 * repeated starts, live streams, and marks kept 10 minutes for ended IDs (at
 * most 16 per End User, those without a kept final text dropped first), each
 * with the final or failed event it may still give. A live dictation counts
 * in memory at liveDictationBytes, a kept result at its text. Every 250 ms
 * the clocks run, and a live stream ends once the check of wisp-proxy no
 * longer trusts it. When an Assistant is replaced,
 * each of its dictations with an older known version takes its updatedAt and
 * allowed origins. This ends an event stream from an origin no longer allowed.
 * The dictation ends if the Assistant no longer allows realtime dictation. When an
 * Assistant is deleted, its dictations end and drop the results they keep. An
 * opening reads the Assistant again once it is registered and applies that
 * read to itself only, so a change that raced the start reaches it. A start
 * that took from the start limits and then ends without an acceptance, for
 * want of memory or because its opening failed, leaves a mark, so a repeated
 * PUT or the SDK's DELETE for that ID takes nothing more. On an Assistant
 * without a backend, a start or an unseen DELETE takes from the Assistant's
 * own bucket before anything else, and a start reads the daily allowance
 * before it takes from the shared buckets, so a spent allowance or a busy
 * Assistant costs the Organization and the provider nothing.
 */
export function createRealtimeDictations(dependencies: RealtimeDependencies) {
  const now = dependencies.now ?? Date.now;
  const openingMs = dependencies.openingMs ?? defaultOpeningMs;
  const entries = new Map<string, RealtimeEntry>();
  const places = createPlaces();
  const ledgerClosings = new Set<Promise<void>>();
  let closed = false;

  const memory = dependencies.memory((key) => {
    const entry = entries.get(key);
    if (entry?.state === "ended") {
      entry.events = undefined;
    }
  });

  const { markEnded, dropMark } = createMarks(entries, memory, now);

  const ended = (owner: RealtimeOwner, acceptanceID: string, stream: RealtimeStream, end: StreamEnd, close: (forwardedMs: number) => Promise<void>) => {
    const { key, place } = owner;
    const { origins, assistantUpdatedAt, dictationSecondsPerDay } = entries.get(key) ?? noAccess;
    const access: RealtimeAccess = { origins, assistantUpdatedAt, dictationSecondsPerDay };
    places.release(place);
    const closing = close(end.forwardedMs).finally(() => ledgerClosings.delete(closing));
    ledgerClosings.add(closing);
    if (end.kind === "cancelled") {
      memory.release(key);
      return markEnded(key, place, acceptanceID, undefined, access);
    }
    memory.keepResult(key, stream.events.keptBytes());
    markEnded(key, place, acceptanceID, stream.events, access);
  };

  const isOwnOpening = (owner: RealtimeOwner, acceptanceID: string) => {
    const entry = entries.get(owner.key);
    return entry?.state === "opening" && entry.acceptanceID === acceptanceID;
  };

  const giveUp = (owner: RealtimeOwner, acceptanceID: string, answer: StartAnswer = { kind: "refused", refusal: "dictationUnavailable" }): StartAnswer => {
    if (isOwnOpening(owner, acceptanceID)) {
      places.release(owner.place);
      memory.release(owner.key);
      markEnded(owner.key, owner.place, acceptanceID, undefined, noAccess);
      const ended = entries.get(owner.key);
      if (ended?.state === "ended" && answer.kind === "refused" && answer.retryAt !== undefined) {
        ended.refusal = answer;
      }
    }
    return answer;
  };

  const stoppedOpening = (owner: RealtimeOwner, acceptanceID: string): StartAnswer => {
    if (isOwnOpening(owner, acceptanceID)) {
      return giveUp(owner, acceptanceID);
    }
    return { kind: "refused", refusal: "dictationEnded" };
  };

  const open = async (owner: RealtimeOwner, request: RealtimeStartRequest, acceptanceID: string, abort: AbortController, sharedTaken: boolean): Promise<StartAnswer> => {
    const started: { stream?: RealtimeStream } = {};
    let link: OrganizationLink;
    try {
      const current = await request.currentAssistant();
      if (isOwnOpening(owner, acceptanceID)) {
        applyAssistant(owner.key, owner.organizationID, current);
      }
      if (!isOwnOpening(owner, acceptanceID)) {
        return stoppedOpening(owner, acceptanceID);
      }
      link = await request.organizationLink();
      if (link.kind === "refused") {
        return giveUp(owner, acceptanceID, link);
      }
      const limit = entries.get(owner.key)?.dictationSecondsPerDay;
      if (limit !== undefined && isOwnOpening(owner, acceptanceID)) {
        const budget = await request.secondsLeft(limit);
        if (budget.left <= 0) {
          return giveUp(owner, acceptanceID, { kind: "refused", refusal: "dictationBudgetExhausted", retryAt: budget.retryAt });
        }
      }
      if (!sharedTaken && isOwnOpening(owner, acceptanceID)) {
        const retryAfterSeconds = dependencies.takeStart(owner.organizationID, owner.place);
        if (retryAfterSeconds !== undefined) {
          return giveUp(owner, acceptanceID, { kind: "refused", refusal: "tooManyStarts", retryAfterSeconds });
        }
      }
    } catch {
      return giveUp(owner, acceptanceID);
    }
    if (abort.signal.aborted) {
      return stoppedOpening(owner, acceptanceID);
    }
    const deadline = new AbortController();
    const deadlineTimer = setTimeout(() => deadline.abort(), openingMs);
    const opening = await openRealtime({
      proxy: dependencies.proxy,
      model: dependencies.model,
      clerkOrganizationID: link.clerkOrganizationID,
      onDelta: (delta) => started.stream?.delta(delta),
      signal: AbortSignal.any([abort.signal, deadline.signal]),
    }).finally(() => clearTimeout(deadlineTimer));
    const endedFirst = abort.signal.aborted || !isOwnOpening(owner, acceptanceID);
    if (opening.kind === "accepted" && (endedFirst || !dependencies.proxy.liveStreamTrusted())) {
      opening.upstream.abort();
    }
    if (endedFirst) {
      return stoppedOpening(owner, acceptanceID);
    }
    if (opening.kind !== "accepted" || !dependencies.proxy.liveStreamTrusted()) {
      return giveUp(owner, acceptanceID);
    }
    const inner = createDictationLedger(dependencies.ledger, dependencies.corrections, { scope: request.scope, modelID: dependencies.model.modelID, dictationKey: owner.key, acceptanceID });
    const ledger = withAllowance(inner, { connections: dependencies.ledger, scope: request.scope, acceptanceID, limit: entries.get(owner.key)?.dictationSecondsPerDay });
    const stream = startRealtimeStream({
      upstream: opening.upstream,
      ledger,
      language: request.language,
      roomBytes: request.roomBytes,
      now,
      trusted: dependencies.proxy.liveStreamTrusted,
      onEnd: (end) => started.stream && ended(owner, acceptanceID, started.stream, end, ledger.close),
    });
    started.stream = stream;
    const { origins, assistantUpdatedAt, dictationSecondsPerDay } = entries.get(owner.key) ?? accessOf(request.assistant);
    entries.set(owner.key, { state: "live", acceptanceID, place: owner.place, stream, origins, assistantUpdatedAt, dictationSecondsPerDay });
    return { kind: "accepted", acceptanceID };
  };

  const start = (request: RealtimeStartRequest): Promise<StartAnswer> => {
    const owner = ownerOf(request.scope, request.dictationID);
    const entry = entries.get(owner.key);
    if (entry?.state === "opening") {
      return entry.answer;
    }
    if (entry?.state === "live") {
      return Promise.resolve({ kind: "accepted", acceptanceID: entry.acceptanceID });
    }
    if (entry?.state === "ended") {
      if (entry.refusal?.retryAt !== undefined && Date.parse(entry.refusal.retryAt) > now()) {
        return Promise.resolve(entry.refusal);
      }
      return Promise.resolve({ kind: "refused", refusal: "dictationEnded" });
    }
    if (closed) {
      return Promise.resolve({ kind: "refused", refusal: "dictationUnavailable" });
    }
    if (places.has(owner.place)) {
      return Promise.resolve({ kind: "refused", refusal: "dictationInProgress" });
    }
    const sharedFirst = !isPublic(request.assistant);
    let retryAfterSeconds: number | undefined;
    if (sharedFirst) {
      retryAfterSeconds = dependencies.takeStart(owner.organizationID, owner.place);
    } else {
      retryAfterSeconds = dependencies.takePublicStart(owner.organizationID, request.scope.assistantID);
    }
    if (retryAfterSeconds !== undefined) {
      return Promise.resolve({ kind: "refused", refusal: "tooManyStarts", retryAfterSeconds });
    }
    if (!memory.admitLive(owner.organizationID, owner.key, liveDictationBytes(request.roomBytes))) {
      markEnded(owner.key, owner.place, undefined, undefined, noAccess);
      return Promise.resolve({ kind: "refused", refusal: "realtimeFull" });
    }
    places.take(owner.place);
    const acceptanceID = randomUUID();
    const abort = new AbortController();
    const answer = open(owner, request, acceptanceID, abort, sharedFirst).catch(() => giveUp(owner, acceptanceID));
    entries.set(owner.key, { state: "opening", acceptanceID, place: owner.place, abort, answer, ...accessOf(request.assistant) });
    return answer;
  };

  const end = (owner: RealtimeOwner, chargeUnseen: boolean, publicAssistantID?: string): { refusal: RealtimeRefusal; retryAfterSeconds: number } | undefined => {
    const entry = entries.get(owner.key);
    let retryAfterSeconds: number | undefined;
    if (!entry && chargeUnseen && publicAssistantID !== undefined) {
      retryAfterSeconds = dependencies.takePublicStart(owner.organizationID, publicAssistantID);
    }
    if (!entry && chargeUnseen && retryAfterSeconds === undefined) {
      retryAfterSeconds = dependencies.takeStart(owner.organizationID, owner.place);
    }
    if (retryAfterSeconds !== undefined) {
      return { refusal: "tooManyStarts", retryAfterSeconds };
    }
    if (!entry) {
      markEnded(owner.key, owner.place, undefined, undefined, noAccess);
      return undefined;
    }
    if (entry.state === "opening") {
      entry.abort.abort();
      places.release(owner.place);
      memory.release(owner.key);
      markEnded(owner.key, owner.place, entry.acceptanceID, undefined, noAccess);
      return undefined;
    }
    if (entry.state === "live") {
      entry.stream.cancel();
      return undefined;
    }
    entry.events?.close();
    entry.events = undefined;
    memory.release(owner.key);
    return undefined;
  };

  const { live, events } = createCallAccess(entries, memory);

  const eventsOf = (entry: RealtimeEntry) => {
    if (entry.state === "live") {
      return entry.stream.events;
    }
    if (entry.state === "ended") {
      return entry.events;
    }
    return undefined;
  };

  const applyAssistant = (key: string, organizationID: string, assistant: AssistantVersion | undefined) => {
    const entry = entries.get(key);
    if (!entry) {
      return;
    }
    if (assistant) {
      if (assistant.updatedAt <= entry.assistantUpdatedAt) {
        return;
      }
      entry.origins = assistant.document.allowedOrigins;
      entry.assistantUpdatedAt = assistant.updatedAt;
      entry.dictationSecondsPerDay = assistant.document.limits.dictationSecondsPerDay;
      if (entry.state === "ended") {
        entry.refusal = undefined;
      }
      eventsOf(entry)?.closeOutside(entry.origins);
    }
    const suspended = assistant?.document.access === "noBackend" && assistant.document.publicAccess !== true;
    if (assistant?.document.dictation && assistant.document.realtimeDictation && !suspended) {
      return;
    }
    if (entry.state === "live") {
      entry.stream.fail("assistantChanged");
    }
    if (entry.state === "opening") {
      end({ key, place: entry.place, organizationID }, false);
    }
    const after = entries.get(key);
    if (!assistant && after?.state === "ended") {
      after.events?.close();
      after.events = undefined;
      memory.release(key);
    }
  };

  const assistantChanged = (organizationID: string, assistantID: string, assistant: AssistantVersion | undefined) => {
    for (const key of [...entries.keys()]) {
      if (key.startsWith(`${organizationID}/${assistantID}/`)) {
        applyAssistant(key, organizationID, assistant);
      }
    }
  };

  const tick = () => {
    const at = now();
    const trusted = dependencies.proxy.liveStreamTrusted();
    for (const [key, entry] of entries) {
      if (entry.state === "live" && !trusted) {
        entry.stream.fail("proxyDistrusted");
      } else if (entry.state === "live") {
        entry.stream.tick();
      } else if (entry.state === "ended" && at >= entry.expiresAt) {
        entry.events?.close();
        dropMark(key, entry.place);
      }
    }
  };

  const timer = setInterval(tick, tickMs);
  timer.unref();

  const close = async () => {
    closed = true;
    clearInterval(timer);
    for (const entry of entries.values()) {
      if (entry.state === "opening") {
        entry.abort.abort();
      }
      if (entry.state === "live") {
        entry.stream.fail("shuttingDown");
      }
    }
    await Promise.race([Promise.all(ledgerClosings), new Promise((resolve) => setTimeout(resolve, shutdownWaitMs).unref())]);
  };

  return {
    start,
    end,
    live,
    events,
    assistantChanged,
    tick,
    close,
    places,
    takePublicClip: dependencies.takePublicClip,
  };
}

export type RealtimeDictations = ReturnType<typeof createRealtimeDictations>;
