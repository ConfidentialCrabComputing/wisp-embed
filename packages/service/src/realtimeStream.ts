import { chunkBytes, chunkMs, maxChunksAhead, textMarginBytes } from "@usewisp/embed-protocol/realtimeDictation";
import type { RealtimeFailureReason } from "@usewisp/embed-protocol/realtimeDictation";
import { createRealtimeEvents } from "./realtimeEvents.js";
import { createIdleRule } from "./realtimeIdle.js";
import type { RealtimeEvents } from "./realtimeEvents.js";
import type { AllowanceLedger } from "./realtimeAllowance.js";
import type { RealtimeUpstream } from "./realtimeProxy.js";
import { fitToRoom, utf8Length } from "./realtimeText.js";

export const realtimeTimings = {
  noAudioMs: 5_000,
  noChunkMs: 15_000,
  gapMs: 5_000,
  forwardWaitMs: 10_000,
  stopAfterEventMs: 20_000,
  idleAudioMs: 20_000,
  idleLagMs: 15_000,
  commitMs: 30_000,
};

export const maxHeldBytes = 960_000;

const textSlackBytes = 1024;

export type StreamEnd = { kind: "final" | "failed" | "cancelled"; forwardedMs: number };

export type ChunkAnswer = "ok" | "invalidChunk" | "ended";

export interface StreamOptions {
  upstream: RealtimeUpstream;
  ledger: AllowanceLedger;
  language: string;
  roomBytes: number;
  now: () => number;
  trusted: () => boolean;
  onEnd: (end: StreamEnd) => void;
}

export interface RealtimeStream {
  events: RealtimeEvents;
  chunk: (index: number, audio: Uint8Array) => ChunkAnswer;
  stop: (lastIndex: number) => "ok" | "invalidStop" | "ended";
  delta: (text: string) => void;
  tick: () => void;
  fail: (reason: RealtimeFailureReason) => void;
  cancel: () => void;
}

interface Waiting {
  audio: Uint8Array;
  arrivedAt: number;
}

/*
 * One accepted realtime dictation (ADR 0005, Path, Length and Failure). Chunks
 * of exactly 200 ms are forwarded in index order, each whole second reserved
 * in the ledger first; a repeated index is dropped, and an index more than 32
 * past the next expected one, a chunk of another size, a gap unfilled after
 * 5 seconds, no audio 5 seconds after acceptance, no new chunk for 15
 * seconds before the stop, more than 30 seconds of audio held, audio waiting
 * 10 seconds to be forwarded or a failed ledger write each end it as a
 * failure. The idle rule sends an idle event once 20 seconds of audio
 * forwarded at least 15 seconds ago brought no new text, the text cap a limit
 * event; either asks for the stop within 20 seconds. Once every chunk up to
 * the stop's last index is forwarded the audio ends, which commits, and the
 * done text, cut at a word boundary to the room, is the final text, not
 * confirmed when the cut dropped words. The check of wisp-proxy must still
 * trust the stream right before each chunk goes out, each partial text, the
 * commit and the final text, or the stream fails as proxyDistrusted. When
 * the Assistant's daily allowance grants less than the next chunk, the audio
 * granted is all forwarded, the rest is dropped, a limit event gives the next
 * UTC midnight, and the stream commits on its own, or ends with an empty
 * final text when it forwarded nothing; that final text is not confirmed,
 * since audio was dropped; later chunks and the stop are taken
 * and dropped, so the final text still comes. tick() runs the
 * clocks.
 */
export function startRealtimeStream(options: StreamOptions): RealtimeStream {
  const { upstream, ledger, language, roomBytes, now } = options;
  const events = createRealtimeEvents();
  const acceptedAt = now();
  const outOfOrder = new Map<number, Waiting>();
  const waiting: Waiting[] = [];
  const idleRule = createIdleRule(realtimeTimings);
  let phase: "live" | "committing" | "ended" = "live";
  let nextIndex = 0;
  let highestIndex = -1;
  let lastNewChunkAt: number | undefined;
  let gapSince: number | undefined;
  let stopIndex: number | undefined;
  let endingEventAt: number | undefined;
  let committedAt: number | undefined;
  let forwardedMs = 0;
  let reservedMs = 0;
  let exhausted = false;
  let rawText = "";
  let pumping = false;

  const heldBytes = () => (waiting.length + outOfOrder.size) * chunkBytes;
  const isEnded = () => phase === "ended";

  const end = (kind: StreamEnd["kind"]) => {
    phase = "ended";
    options.onEnd({ kind, forwardedMs });
  };

  const fail = (reason: RealtimeFailureReason) => {
    if (phase === "ended") {
      return;
    }
    upstream.abort();
    events.fail(reason);
    end("failed");
  };

  const settleGap = () => {
    const missingBeforeStop = stopIndex !== undefined && nextIndex <= stopIndex;
    if (outOfOrder.size === 0 && !missingBeforeStop) {
      gapSince = undefined;
      return;
    }
    gapSince ??= now();
  };

  const commitWhenComplete = () => {
    if (phase !== "live" || stopIndex === undefined || nextIndex <= stopIndex || waiting.length > 0) {
      return;
    }
    if (!options.trusted()) {
      return fail("proxyDistrusted");
    }
    phase = "committing";
    committedAt = now();
    upstream.commit();
    events.commit();
  };

  const exhaust = (retryAt: string | undefined) => {
    if (phase !== "live") {
      return;
    }
    exhausted = true;
    waiting.length = 0;
    outOfOrder.clear();
    gapSince = undefined;
    endingEventAt = now();
    events.control("limit", retryAt);
    if (!options.trusted()) {
      return fail("proxyDistrusted");
    }
    if (forwardedMs === 0) {
      upstream.abort();
      events.finish("", false);
      return end("final");
    }
    phase = "committing";
    committedAt = now();
    upstream.commit();
    events.commit();
  };

  const pump = async () => {
    if (pumping) {
      return;
    }
    pumping = true;
    try {
      while (phase === "live" && waiting[0]) {
        if (reservedMs < forwardedMs + chunkMs) {
          const throughMs = Math.ceil((forwardedMs + waiting.length * chunkMs) / 1000) * 1000;
          const reserved = await ledger.reserve(throughMs);
          reservedMs = reserved.throughMs;
          if (reservedMs < forwardedMs + chunkMs) {
            return exhaust(reserved.retryAt);
          }
        }
        const next = waiting[0];
        if (phase !== "live" || !next) {
          return;
        }
        if (!options.trusted()) {
          return fail("proxyDistrusted");
        }
        await upstream.write(next.audio);
        waiting.shift();
        forwardedMs += chunkMs;
        idleRule.forwarded(now(), forwardedMs);
        ledger.forwarded(forwardedMs);
      }
    } catch {
      let reason: RealtimeFailureReason = "providerFailed";
      if (reservedMs < forwardedMs + chunkMs) {
        reason = "ledgerFailed";
      }
      fail(reason);
    } finally {
      pumping = false;
    }
    commitWhenComplete();
  };

  const chunk = (index: number, audio: Uint8Array): ChunkAnswer => {
    if (phase === "ended") {
      return "ended";
    }
    if (exhausted) {
      return "ok";
    }
    if (audio.byteLength !== chunkBytes) {
      fail("invalidChunk");
      return "invalidChunk";
    }
    if (index < nextIndex || outOfOrder.has(index) || (stopIndex !== undefined && index > stopIndex)) {
      return "ok";
    }
    if (index > nextIndex + maxChunksAhead) {
      fail("chunkTooFarAhead");
      return "ended";
    }
    lastNewChunkAt = now();
    highestIndex = Math.max(highestIndex, index);
    outOfOrder.set(index, { audio, arrivedAt: now() });
    let ready = outOfOrder.get(nextIndex);
    while (ready) {
      outOfOrder.delete(nextIndex);
      waiting.push(ready);
      nextIndex += 1;
      ready = outOfOrder.get(nextIndex);
    }
    if (heldBytes() > maxHeldBytes) {
      fail("heldAudioFull");
      return "ended";
    }
    settleGap();
    void pump();
    return "ok";
  };

  const stop = (lastIndex: number) => {
    if (phase === "ended") {
      return "ended";
    }
    if (exhausted) {
      return "ok";
    }
    if (stopIndex !== undefined) {
      if (lastIndex === stopIndex) {
        return "ok";
      }
      return "invalidStop";
    }
    if (lastNewChunkAt === undefined || now() - lastNewChunkAt > realtimeTimings.noChunkMs) {
      fail("noChunk");
      return "ended";
    }
    if (lastIndex < highestIndex) {
      fail("invalidStop");
      return "invalidStop";
    }
    stopIndex = lastIndex;
    settleGap();
    commitWhenComplete();
    if (isEnded()) {
      return "ended";
    }
    return "ok";
  };

  const ending = (type: "idle" | "limit") => {
    if (endingEventAt !== undefined || stopIndex !== undefined) {
      return;
    }
    endingEventAt = now();
    events.control(type);
  };

  const delta = (text: string) => {
    if (phase === "ended" || text === "") {
      return;
    }
    if (!options.trusted()) {
      return fail("proxyDistrusted");
    }
    const roomLeft = roomBytes + textSlackBytes - utf8Length(rawText);
    if (roomLeft > 0) {
      rawText += text.slice(0, roomLeft);
    }
    idleRule.textChanged(forwardedMs);
    events.setText(fitToRoom(rawText, roomBytes, language).text);
    if (utf8Length(rawText) >= roomBytes - textMarginBytes) {
      ending("limit");
    }
  };

  const tick = () => {
    if (phase === "ended") {
      return;
    }
    const at = now();
    if (committedAt !== undefined) {
      if (at - committedAt >= realtimeTimings.commitMs) {
        fail("providerFailed");
      }
      return;
    }
    const oldestArrival = Math.min(...waiting.map((each) => each.arrivedAt));
    if (lastNewChunkAt === undefined && at - acceptedAt >= realtimeTimings.noAudioMs) {
      return fail("noAudio");
    }
    if (stopIndex === undefined && lastNewChunkAt !== undefined && at - lastNewChunkAt > realtimeTimings.noChunkMs) {
      return fail("noChunk");
    }
    if (gapSince !== undefined && at - gapSince >= realtimeTimings.gapMs) {
      return fail("gapNotFilled");
    }
    if (at - oldestArrival > realtimeTimings.forwardWaitMs) {
      return fail("forwardingStalled");
    }
    if (endingEventAt !== undefined && stopIndex === undefined && at - endingEventAt >= realtimeTimings.stopAfterEventMs) {
      return fail("noStop");
    }
    if (idleRule.idle(at)) {
      ending("idle");
    }
  };

  void upstream.outcome.then((outcome) => {
    if (phase === "ended") {
      return;
    }
    if (outcome.kind === "failed" || phase !== "committing") {
      return fail("providerFailed");
    }
    if (!options.trusted()) {
      return fail("proxyDistrusted");
    }
    const fitted = fitToRoom(outcome.text, roomBytes, language);
    events.finish(fitted.text, !fitted.cut && !exhausted);
    end("final");
  });

  return {
    events,
    chunk,
    stop,
    delta,
    tick,
    fail,
    cancel: () => {
      if (phase === "ended") {
        return;
      }
      upstream.abort();
      events.close();
      end("cancelled");
    },
  };
}
