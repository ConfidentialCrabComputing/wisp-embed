import { budgetRetryAt } from "@usewisp/embed-protocol/dictation";
import { readSSE } from "@usewisp/embed-protocol/sse";
import { realtimeChunkPath, realtimeDictationPath, realtimeEventSchema, realtimeEventsPath, realtimeRefusalSchema, realtimeStopPath } from "@usewisp/embed-protocol/realtimeDictation";
import type { RealtimeEvent, RealtimeFailureReason } from "@usewisp/embed-protocol/realtimeDictation";
import { isRecord, parseJSON } from "./channelService.js";
import { maxWaitMs } from "./realtimeChunks.js";
import type { ChunkAnswer, ChunkUploader, UploadFailure } from "./realtimeChunks.js";
import { applyPartial } from "./realtimeText.js";
import type { PartialText } from "./realtimeText.js";
import { isResponse } from "./transport.js";
import type { Answer, Transport } from "./transport.js";

export type RealtimeEndReason = RealtimeFailureReason | UploadFailure | "captureIncomplete" | "dictationExpired" | "noCommit" | "noFinal" | "protocolError";

export type RealtimeEnd = { kind: "final"; text: string; confirmed: boolean; retryAt?: string } | { kind: "failed"; text: string; reason: RealtimeEndReason; retryAt?: string };

export interface RealtimeTarget {
  transport: Transport;
  assistantID: string;
  dictationID: string;
}

export interface AcceptedDictation {
  stop: () => void;
  uploadFailed: (failure: UploadFailure) => void;
  cancel: () => void;
  ended: Promise<RealtimeEnd>;
}

export const commitWaitMs = 30_000;
export const finalWaitMs = 15_000;
const resumeAfterMs = 500;
const lostAnswers = ["responseLost", "streamBroken", "busy", "aborted"];
const eventTypes = ["partial", "idle", "limit", "commit", "final", "failed"];

export function discardBody(answer: Answer): void {
  if (isResponse(answer)) {
    void answer.body?.cancel().catch(() => undefined);
  }
}

function refusalReason(answer: Answer): RealtimeEndReason | undefined {
  if (isResponse(answer)) {
    if (answer.status === 410) {
      return "dictationExpired";
    }
    return "dictationEnded";
  }
  if (lostAnswers.includes(answer.failure)) {
    return undefined;
  }
  return "channelFailed";
}

async function isDictationEnded(answer: Answer): Promise<boolean> {
  if (!isResponse(answer) || answer.status !== 409) {
    return false;
  }
  const body: unknown = await answer.json().catch(() => undefined);
  return realtimeRefusalSchema.safeParse(body).data?.error === "dictationEnded";
}

async function chunkAnswerOf(answer: Answer): Promise<ChunkAnswer> {
  if (isResponse(answer) && answer.ok) {
    discardBody(answer);
    return "acknowledged";
  }
  if (isResponse(answer) && (await isDictationEnded(answer))) {
    return "dictationEnded";
  }
  if (isResponse(answer)) {
    discardBody(answer);
    return "chunkRefused";
  }
  if (lostAnswers.includes(answer.failure)) {
    return "retry";
  }
  return "channelFailed";
}

export function sendDelete(target: RealtimeTarget): void {
  void target.transport.send(realtimeDictationPath(target.assistantID, target.dictationID), { method: "DELETE", observeStatus: false, cleanup: true }).then(discardBody);
}

/*
 * Follows one accepted realtime dictation (ADR 0005, Path, Length and
 * Failure). It starts the chunk uploader, and reads the event stream from
 * the last event applied, resumed after a stream that breaks: partial text
 * goes to onText, an idle or limit event asks the caller to stop capture,
 * and the reset a limit event gives for a spent daily allowance goes on the
 * end.
 *
 * stop() sends the stop with the last index once every chunk is
 * acknowledged. It fails when the stop has not left 10 seconds after that,
 * or has no acknowledgement 10 seconds after it first left. The stop is not
 * sent again once the commit event came, and a resend under way is then
 * aborted. A dictationEnded refusal after a stop whose answer was lost
 * counts as an acknowledgement, as the lost stop may have reached the
 * service; any other refusal ends the dictation.
 *
 * The dictation fails with the partial text when the uploader fails, a
 * request is refused, a handshake fails, no commit event comes 30 seconds
 * after the stop is acknowledged, or no final text comes 15 seconds after
 * the commit event. A chunk refused with dictationEnded stops the capture
 * and waits 15 seconds for the event that tells why, then fails with
 * dictationEnded. An event whose ID is not a positive safe integer equal to
 * its SSE id, or a known event that does not parse, is a protocol error; an
 * event of an unknown type is skipped. Every end sends a DELETE, which
 * acknowledges a final text and frees a failed dictation; cancel() sends
 * one and ends nothing else.
 */
export function followAcceptedDictation(target: RealtimeTarget, acceptanceID: string, uploader: ChunkUploader, callbacks: { onText: (text: string) => void; onStopNeeded: () => void }): AcceptedDictation {
  const { transport, assistantID, dictationID } = target;
  const closing = new AbortController();
  let partial: PartialText = { eventID: 0, text: "" };
  let lastEventID = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let committed = false;
  let limitRetryAt: string | undefined;
  let stopAttempt: AbortController | undefined;
  let stopping = false;
  let settle: (end: RealtimeEnd) => void = () => undefined;
  const ended = new Promise<RealtimeEnd>((resolve) => {
    settle = resolve;
  });
  const end = (result: RealtimeEnd) => {
    if (closing.signal.aborted) {
      return;
    }
    closing.abort();
    clearTimeout(timer);
    uploader.close();
    sendDelete(target);
    if (limitRetryAt !== undefined) {
      result.retryAt = limitRetryAt;
    }
    settle(result);
  };
  const fail = (reason: RealtimeEndReason) => end({ kind: "failed", text: partial.text, reason });
  const wait = (ms: number, reason: RealtimeEndReason) => {
    clearTimeout(timer);
    timer = setTimeout(() => fail(reason), ms);
  };

  const apply = (event: RealtimeEvent) => {
    lastEventID = event.eventID;
    if (event.type === "partial") {
      partial = applyPartial(partial, event);
      callbacks.onText(partial.text);
    } else if (event.type === "idle" || event.type === "limit") {
      if (event.type === "limit") {
        limitRetryAt = budgetRetryAt(event, null, Date.now());
      }
      callbacks.onStopNeeded();
    } else if (event.type === "commit") {
      committed = true;
      stopAttempt?.abort();
      wait(finalWaitMs, "noFinal");
    } else if (event.type === "final") {
      end({ kind: "final", text: event.text, confirmed: event.confirmed });
    } else {
      fail(event.reason);
    }
  };

  const readFrames = async (body: ReadableStream<Uint8Array>) => {
    for await (const frame of readSSE(body)) {
      const payload = parseJSON(frame.data);
      if (!isRecord(payload) || typeof payload.eventID !== "number" || !Number.isSafeInteger(payload.eventID) || payload.eventID < 1 || frame.eventID !== String(payload.eventID)) {
        fail("protocolError");
        return;
      }
      if (payload.eventID <= lastEventID) {
        continue;
      }
      if (typeof payload.type !== "string" || !eventTypes.includes(payload.type)) {
        lastEventID = payload.eventID;
        continue;
      }
      const event = realtimeEventSchema.safeParse(payload);
      if (!event.success) {
        fail("protocolError");
        return;
      }
      apply(event.data);
      if (closing.signal.aborted) {
        return;
      }
    }
  };

  const readEvents = async () => {
    while (!closing.signal.aborted) {
      const answer = await transport.send(realtimeEventsPath(assistantID, dictationID, acceptanceID, lastEventID), { method: "GET", accept: "text/event-stream", signal: closing.signal, observeStatus: false });
      if (closing.signal.aborted) {
        return;
      }
      if (!isResponse(answer) || !answer.ok || !answer.body) {
        const reason = refusalReason(answer);
        if (reason) {
          fail(reason);
          return;
        }
      } else {
        await readFrames(answer.body).catch(() => undefined);
      }
      await new Promise((resolve) => setTimeout(resolve, resumeAfterMs));
    }
  };

  const sendStop = async (lastIndex: number) => {
    let firstSent = false;
    let mayHaveStopped = false;
    if (!committed) {
      wait(maxWaitMs, "audioWaited");
    }
    while (!closing.signal.aborted && !committed) {
      let sent = false;
      const onSent = () => {
        if (!firstSent && !committed) {
          wait(maxWaitMs, "audioWaited");
        }
        firstSent = true;
        sent = true;
      };
      const attempt = new AbortController();
      stopAttempt = attempt;
      const answer = await transport.send(realtimeStopPath(assistantID, dictationID, acceptanceID), { method: "PUT", body: JSON.stringify({ lastIndex }), signal: AbortSignal.any([attempt.signal, closing.signal]), observeStatus: false, onSent });
      stopAttempt = undefined;
      const acknowledged = (isResponse(answer) && answer.ok) || (mayHaveStopped && (await isDictationEnded(answer)));
      if (closing.signal.aborted || committed) {
        discardBody(answer);
        return;
      }
      if (acknowledged) {
        discardBody(answer);
        wait(commitWaitMs, "noCommit");
        return;
      }
      mayHaveStopped ||= sent;
      const reason = refusalReason(answer);
      if (reason) {
        discardBody(answer);
        fail(reason);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, resumeAfterMs));
    }
  };

  uploader.start(async (index, bytes, signal, onSent) => {
    const answer = await transport.send(realtimeChunkPath(assistantID, dictationID, acceptanceID, index), { method: "PUT", body: bytes, contentType: "application/octet-stream", signal: AbortSignal.any([signal, closing.signal]), observeStatus: false, onSent });
    return chunkAnswerOf(answer);
  });
  void readEvents();

  const uploadFailed = (failure: UploadFailure) => {
    if (failure !== "dictationEnded") {
      fail(failure);
      return;
    }
    stopping = true;
    if (!committed) {
      wait(finalWaitMs, "dictationEnded");
    }
    callbacks.onStopNeeded();
  };

  return {
    stop: () => {
      if (stopping) {
        return;
      }
      stopping = true;
      void uploader.drained().then((lastIndex) => sendStop(lastIndex));
    },
    uploadFailed,
    cancel: () => {
      if (!closing.signal.aborted) {
        closing.abort();
        clearTimeout(timer);
        uploader.close();
        sendDelete(target);
      }
    },
    ended,
  };
}
