import { randomUUID } from "node:crypto";
import type { RealtimeRefusal } from "@usewisp/embed-protocol/realtimeDictation";
import type { TranscriptionModel } from "./config.js";
import type { LedgerConnections } from "./ledgerConnections.js";
import type { ProxySettings } from "./modelStream.js";
import { createDictationLedger } from "./realtimeLedger.js";
import type { RealtimeMemory } from "./realtimeMemory.js";
import { createPlaces, ownerOf } from "./realtimeOwner.js";
import type { AssistantSwitches, LiveCall, RealtimeEntry, RealtimeOwner, RealtimeStartRequest, StartAnswer } from "./realtimeOwner.js";
import { createMarks } from "./realtimeMarks.js";
import { openRealtime } from "./realtimeProxy.js";
import { maxHeldBytes, startRealtimeStream } from "./realtimeStream.js";
import type { RealtimeStream, StreamEnd } from "./realtimeStream.js";

export interface RealtimeDependencies {
  proxy: ProxySettings & { liveStreamTrusted: () => boolean };
  model: TranscriptionModel;
  ledger: LedgerConnections;
  memory: (onEvict: (key: string) => void) => RealtimeMemory;
  takeStart: (organizationID: string, place: string) => number | undefined;
  now?: () => number;
  openingMs?: number;
}

const tickMs = 250;
const defaultOpeningMs = 40_000;
const shutdownWaitMs = 10_000;

/*
 * Every realtime dictation of this process (ADR 0005, Start and State): one
 * place per End User shared with clip dictation, an opening shared by
 * repeated starts, live streams, and marks kept 10 minutes for ended IDs (at
 * most 16 per End User, those without a kept final text dropped first), each
 * with the final or failed event it may still give. A live dictation counts
 * in memory at its room in UTF-16 plus 960 KB of held audio, a kept result
 * at its text. Every 250 ms the clocks run, and a live stream ends once the
 * check of wisp-proxy no longer trusts it. When an Assistant is replaced or
 * deleted, its dictations end if it no longer allows realtime dictation, and
 * otherwise take its new allowed origins. An opening reads the Assistant
 * again once it is registered, so a change that raced the start reaches it.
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
    const origins = entries.get(key)?.origins ?? [];
    places.release(place);
    const closing = close(end.forwardedMs).finally(() => ledgerClosings.delete(closing));
    ledgerClosings.add(closing);
    if (end.kind === "cancelled") {
      memory.release(key);
      return markEnded(key, place, acceptanceID, undefined, origins);
    }
    memory.keepResult(key, stream.events.keptBytes());
    markEnded(key, place, acceptanceID, stream.events, origins);
  };

  const giveUp = (owner: RealtimeOwner): StartAnswer => {
    if (entries.get(owner.key)?.state === "opening") {
      entries.delete(owner.key);
      places.release(owner.place);
      memory.release(owner.key);
    }
    return { kind: "refused", refusal: "dictationUnavailable" };
  };

  const stoppedOpening = (owner: RealtimeOwner): StartAnswer => {
    if (entries.get(owner.key)?.state === "opening") {
      return giveUp(owner);
    }
    return { kind: "refused", refusal: "dictationEnded" };
  };

  const open = async (owner: RealtimeOwner, request: RealtimeStartRequest, acceptanceID: string, abort: AbortController): Promise<StartAnswer> => {
    const started: { stream?: RealtimeStream } = {};
    let clerkOrganizationID: string | undefined;
    try {
      assistantChanged(owner.organizationID, request.scope.assistantID, await request.currentSwitches());
      clerkOrganizationID = await request.clerkOrganizationID();
    } catch {
      return giveUp(owner);
    }
    if (abort.signal.aborted) {
      return stoppedOpening(owner);
    }
    const deadline = new AbortController();
    const deadlineTimer = setTimeout(() => deadline.abort(), openingMs);
    const opening = await openRealtime({
      proxy: dependencies.proxy,
      model: dependencies.model,
      clerkOrganizationID,
      onDelta: (delta) => started.stream?.delta(delta),
      signal: AbortSignal.any([abort.signal, deadline.signal]),
    }).finally(() => clearTimeout(deadlineTimer));
    const endedFirst = abort.signal.aborted || entries.get(owner.key)?.state !== "opening";
    if (opening.kind === "accepted" && (endedFirst || !dependencies.proxy.liveStreamTrusted())) {
      opening.upstream.abort();
    }
    if (endedFirst) {
      return stoppedOpening(owner);
    }
    if (opening.kind !== "accepted" || !dependencies.proxy.liveStreamTrusted()) {
      return giveUp(owner);
    }
    const ledger = createDictationLedger(dependencies.ledger, { scope: request.scope, modelID: dependencies.model.modelID, dictationKey: owner.key, acceptanceID });
    const stream = startRealtimeStream({
      upstream: opening.upstream,
      ledger,
      language: request.language,
      roomBytes: request.roomBytes,
      now,
      onEnd: (end) => started.stream && ended(owner, acceptanceID, started.stream, end, ledger.close),
    });
    started.stream = stream;
    const origins = entries.get(owner.key)?.origins ?? request.origins;
    entries.set(owner.key, { state: "live", acceptanceID, place: owner.place, stream, origins });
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
      return Promise.resolve({ kind: "refused", refusal: "dictationEnded" });
    }
    if (closed) {
      return Promise.resolve({ kind: "refused", refusal: "dictationUnavailable" });
    }
    if (places.has(owner.place)) {
      return Promise.resolve({ kind: "refused", refusal: "dictationInProgress" });
    }
    const retryAfterSeconds = dependencies.takeStart(owner.organizationID, owner.place);
    if (retryAfterSeconds !== undefined) {
      return Promise.resolve({ kind: "refused", refusal: "tooManyStarts", retryAfterSeconds });
    }
    if (!memory.admitLive(owner.organizationID, owner.key, request.roomBytes * 2 + maxHeldBytes)) {
      return Promise.resolve({ kind: "refused", refusal: "realtimeFull" });
    }
    places.take(owner.place);
    const acceptanceID = randomUUID();
    const abort = new AbortController();
    const answer = open(owner, request, acceptanceID, abort).catch(() => giveUp(owner));
    entries.set(owner.key, { state: "opening", acceptanceID, place: owner.place, abort, answer, origins: request.origins });
    return answer;
  };

  const end = (owner: RealtimeOwner, chargeUnseen: boolean): { refusal: RealtimeRefusal; retryAfterSeconds: number } | undefined => {
    const entry = entries.get(owner.key);
    let retryAfterSeconds: number | undefined;
    if (!entry && chargeUnseen) {
      retryAfterSeconds = dependencies.takeStart(owner.organizationID, owner.place);
    }
    if (retryAfterSeconds !== undefined) {
      return { refusal: "tooManyStarts", retryAfterSeconds };
    }
    if (!entry) {
      markEnded(owner.key, owner.place, undefined, undefined, []);
      return undefined;
    }
    if (entry.state === "opening") {
      entry.abort.abort();
      places.release(owner.place);
      memory.release(owner.key);
      markEnded(owner.key, owner.place, entry.acceptanceID, undefined, []);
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

  const live = (call: LiveCall): RealtimeStream | RealtimeRefusal | "originNotAllowed" => {
    const entry = entries.get(call.owner.key);
    if (!entry) {
      return "dictationNotFound";
    }
    if (entry.acceptanceID !== call.acceptanceID || entry.state === "opening") {
      return "acceptanceMismatch";
    }
    if (call.origin !== undefined && !entry.origins.includes(call.origin)) {
      return "originNotAllowed";
    }
    if (entry.state === "ended") {
      return "dictationEnded";
    }
    return entry.stream;
  };

  const events = (call: LiveCall, after: number): Response | RealtimeRefusal | "originNotAllowed" => {
    const entry = entries.get(call.owner.key);
    if (entry?.state === "ended" && entry.events && entry.acceptanceID === call.acceptanceID) {
      if (call.origin !== undefined && !entry.origins.includes(call.origin)) {
        return "originNotAllowed";
      }
      const response = entry.events.stream(after);
      const terminal = entry.events.terminal();
      if (terminal && after >= terminal.eventID) {
        entry.events = undefined;
        memory.release(call.owner.key);
      }
      return response;
    }
    const stream = live(call);
    if (typeof stream === "string") {
      if (stream === "dictationEnded" || stream === "dictationNotFound") {
        return "dictationExpired";
      }
      return stream;
    }
    return stream.events.stream(after);
  };

  const assistantChanged = (organizationID: string, assistantID: string, document: AssistantSwitches | undefined) => {
    for (const [key, entry] of entries) {
      if (!key.startsWith(`${organizationID}/${assistantID}/`)) {
        continue;
      }
      if (document?.dictation && document.realtimeDictation) {
        entry.origins = document.allowedOrigins;
      } else if (entry.state === "live") {
        entry.stream.fail("assistantChanged");
      } else if (entry.state === "opening") {
        end({ key, place: entry.place, organizationID }, false);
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
  };
}

export type RealtimeDictations = ReturnType<typeof createRealtimeDictations>;
