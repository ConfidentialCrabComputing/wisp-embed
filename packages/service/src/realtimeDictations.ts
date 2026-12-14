import { randomUUID } from "node:crypto";
import type { RealtimeRefusal } from "@usewisp/embed-protocol/realtimeDictation";
import type { TranscriptionModel } from "./config.js";
import type { LedgerConnections } from "./ledgerConnections.js";
import type { ProxySettings } from "./modelStream.js";
import type { RealtimeEvents } from "./realtimeEvents.js";
import { createDictationLedger } from "./realtimeLedger.js";
import type { RealtimeMemory } from "./realtimeMemory.js";
import { ownerOf } from "./realtimeOwner.js";
import type { LiveCall, RealtimeOwner, RealtimeStartRequest, StartAnswer } from "./realtimeOwner.js";
import { openRealtime } from "./realtimeProxy.js";
import { maxHeldBytes, startRealtimeStream } from "./realtimeStream.js";
import type { RealtimeStream, StreamEnd } from "./realtimeStream.js";

type Entry =
  | { state: "opening"; acceptanceID: string; place: string; abort: AbortController; answer: Promise<StartAnswer> }
  | { state: "live"; acceptanceID: string; place: string; stream: RealtimeStream; origins: readonly string[] }
  | { state: "ended"; acceptanceID: string | undefined; place: string; events: RealtimeEvents | undefined; origins: readonly string[]; expiresAt: number };

export interface RealtimeDependencies {
  proxy: ProxySettings & { liveStreamTrusted: () => boolean };
  model: TranscriptionModel;
  ledger: LedgerConnections;
  memory: (onEvict: (key: string) => void) => RealtimeMemory;
  takeStart: (organizationID: string, place: string) => number | undefined;
  now?: () => number;
  openingMs?: number;
}

const markMs = 600_000;
const maxMarksPerEndUser = 16;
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
 * check of wisp-proxy no longer trusts it.
 */
export function createRealtimeDictations(dependencies: RealtimeDependencies) {
  const now = dependencies.now ?? Date.now;
  const openingMs = dependencies.openingMs ?? defaultOpeningMs;
  const entries = new Map<string, Entry>();
  const marks = new Map<string, string[]>();
  const places = new Set<string>();
  const ledgerClosings = new Set<Promise<void>>();
  let closed = false;

  const memory = dependencies.memory((key) => {
    const entry = entries.get(key);
    if (entry?.state === "ended") {
      entry.events = undefined;
    }
  });

  const dropMark = (key: string, place: string) => {
    entries.delete(key);
    memory.release(key);
    const list = (marks.get(place) ?? []).filter((each) => each !== key);
    if (list.length === 0) {
      marks.delete(place);
      return;
    }
    marks.set(place, list);
  };

  const markEnded = (key: string, place: string, acceptanceID: string | undefined, events: RealtimeEvents | undefined, origins: readonly string[]) => {
    entries.set(key, { state: "ended", acceptanceID, place, events, origins, expiresAt: now() + markMs });
    const older = (marks.get(place) ?? []).filter((each) => each !== key);
    marks.set(place, [...older, key]);
    while (older.length >= maxMarksPerEndUser) {
      const withoutText = older.findIndex((each) => {
        const entry = entries.get(each);
        return entry?.state !== "ended" || entry.events?.terminal()?.type !== "final";
      });
      const [dropped = ""] = older.splice(Math.max(withoutText, 0), 1);
      dropMark(dropped, place);
    }
  };

  const ended = (key: string, place: string, acceptanceID: string, stream: RealtimeStream, origins: readonly string[], end: StreamEnd, close: (forwardedMs: number) => Promise<void>) => {
    places.delete(place);
    const closing = close(end.forwardedMs).finally(() => ledgerClosings.delete(closing));
    ledgerClosings.add(closing);
    if (end.kind === "cancelled") {
      memory.release(key);
      return markEnded(key, place, acceptanceID, undefined, origins);
    }
    memory.keepResult(key, stream.events.keptBytes());
    markEnded(key, place, acceptanceID, stream.events, origins);
  };

  const open = async (owner: RealtimeOwner, request: RealtimeStartRequest, acceptanceID: string, abort: AbortController): Promise<StartAnswer> => {
    const started: { stream?: RealtimeStream } = {};
    const unavailable: StartAnswer = { kind: "refused", refusal: "dictationUnavailable" };
    const giveUp = () => {
      if (entries.get(owner.key)?.state !== "opening") {
        return;
      }
      entries.delete(owner.key);
      places.delete(owner.place);
      memory.release(owner.key);
    };
    let clerkOrganizationID: string | undefined;
    try {
      clerkOrganizationID = await request.clerkOrganizationID();
    } catch {
      giveUp();
      return unavailable;
    }
    const deadline = new AbortController();
    const deadlineTimer = setTimeout(() => deadline.abort(), openingMs);
    const opening = await openRealtime({
      proxy: dependencies.proxy,
      model: dependencies.model,
      clerkOrganizationID,
      onDelta: (delta) => started.stream?.delta(delta),
      signal: AbortSignal.any([abort.signal, deadline.signal]),
    });
    clearTimeout(deadlineTimer);
    const endedFirst = abort.signal.aborted || entries.get(owner.key)?.state !== "opening";
    if (opening.kind === "accepted" && (endedFirst || !dependencies.proxy.liveStreamTrusted())) {
      opening.upstream.abort();
    }
    if (endedFirst) {
      return { kind: "refused", refusal: "dictationEnded" };
    }
    if (opening.kind !== "accepted" || !dependencies.proxy.liveStreamTrusted()) {
      giveUp();
      return unavailable;
    }
    const ledger = createDictationLedger(dependencies.ledger, { scope: request.scope, modelID: dependencies.model.modelID, dictationKey: owner.key, acceptanceID });
    const stream = startRealtimeStream({
      upstream: opening.upstream,
      ledger,
      language: request.language,
      roomBytes: request.roomBytes,
      now,
      onEnd: (end) => started.stream && ended(owner.key, owner.place, acceptanceID, started.stream, request.origins, end, ledger.close),
    });
    started.stream = stream;
    entries.set(owner.key, { state: "live", acceptanceID, place: owner.place, stream, origins: request.origins });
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
    places.add(owner.place);
    const acceptanceID = randomUUID();
    const abort = new AbortController();
    const answer = open(owner, request, acceptanceID, abort);
    entries.set(owner.key, { state: "opening", acceptanceID, place: owner.place, abort, answer });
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
      places.delete(owner.place);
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
      return entry.events.stream(after);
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
    tick,
    close,
    places: {
      take: (place: string) => {
        if (places.has(place)) {
          return false;
        }
        places.add(place);
        return true;
      },
      release: (place: string) => places.delete(place),
    },
  };
}

export type RealtimeDictations = ReturnType<typeof createRealtimeDictations>;
