import { maxMessageBytes } from "@usewisp/embed-protocol/turn";
import { budgetRetryAt } from "@usewisp/embed-protocol/dictation";
import { minRoomBytes, realtimeAcceptanceSchema, realtimeDictationPath, realtimeLanguageOf, realtimeRefusalSchema } from "@usewisp/embed-protocol/realtimeDictation";
import type { Capabilities } from "@usewisp/embed-protocol/capabilities";
import { pcmCaptureSupported, startPcmCapture } from "./pcmCapture.js";
import { createChunkUploader } from "./realtimeChunks.js";
import { discardBody, followAcceptedDictation, sendDelete } from "./acceptedDictation.js";
import type { RealtimeEnd, AcceptedDictation, RealtimeTarget } from "./acceptedDictation.js";
import { isResponse } from "./transport.js";

export interface DictationStart {
  language: string;
  roomBytes: number;
}

export interface RealtimeCapture {
  begin: () => void;
  level: () => number;
  stop: () => void;
  cancel: () => void;
}

export interface RealtimeCallbacks {
  onAccepted: () => void;
  onText: (text: string) => void;
  onStopping: () => void;
  onEnd: (end: RealtimeEnd) => void;
  onGiveUp: (dictationID: string, budgetSpent?: BudgetSpent) => void;
}

export interface BudgetSpent {
  retryAt: string | undefined;
}

export const startWaitMs = 3_000;
export const captureWaitMs = 5_000;
const resendStartMs = 100;

/*
 * The realtime start of a dictation, or undefined for a clip. Options that
 * are not a string language and a finite room, such as the click event a
 * handler like onClick={start} passes, ask for a clip.
 */
export function realtimeStartOf(capabilities: Capabilities, options: DictationStart | undefined): DictationStart | undefined {
  if (typeof options?.language !== "string" || typeof options.roomBytes !== "number" || !Number.isFinite(options.roomBytes) || capabilities.realtimeDictation !== true || !pcmCaptureSupported()) {
    return undefined;
  }
  const language = realtimeLanguageOf(options.language);
  const roomBytes = Math.min(Math.floor(options.roomBytes), maxMessageBytes, capabilities.maxMessageBytes);
  if (language === undefined || !(capabilities.realtimeLanguages ?? []).includes(language) || !(roomBytes >= minRoomBytes)) {
    return undefined;
  }
  return { language, roomBytes };
}

/*
 * Asks the service to accept a realtime dictation with its idempotent start,
 * sent again when its answer is lost. It gives up 3 seconds after the first
 * start left on a ready channel, or 5 seconds after capture started, the
 * channel's handshake included, whichever comes first. The clock decides
 * too, before each try and once the answer is read, so an answer that comes
 * after the deadline is not taken even when the timers fire late. The answer
 * is the acceptance ID, the reset of a spent daily allowance, or undefined
 * on another refusal, a failure or a deadline.
 */
async function requestAcceptance(target: RealtimeTarget, start: DictationStart, captureStartedAt: number, signal: AbortSignal): Promise<string | BudgetSpent | undefined> {
  const expired = new AbortController();
  let deadline = captureStartedAt + captureWaitMs;
  const captureTimer = setTimeout(() => expired.abort(), Math.max(0, deadline - Date.now()));
  let sentTimer: ReturnType<typeof setTimeout> | undefined;
  const onSent = () => {
    if (sentTimer === undefined) {
      deadline = Math.min(deadline, Date.now() + startWaitMs);
      sentTimer = setTimeout(() => expired.abort(), startWaitMs);
    }
  };
  const stop = AbortSignal.any([signal, expired.signal]);
  const late = () => stop.aborted || Date.now() >= deadline;
  try {
    while (!late()) {
      const answer = await target.transport.send(realtimeDictationPath(target.assistantID, target.dictationID), { method: "PUT", body: JSON.stringify(start), signal: stop, observeStatus: false, onSent });
      if (isResponse(answer)) {
        if (answer.status === 429) {
          const arrivedAt = Date.now();
          const refusal: unknown = await answer.json().catch(() => undefined);
          if (!late() && realtimeRefusalSchema.safeParse(refusal).data?.error === "dictationBudgetExhausted") {
            return { retryAt: budgetRetryAt(refusal, answer.headers.get("retry-after"), arrivedAt) };
          }
          return undefined;
        }
        if (answer.status !== 200) {
          discardBody(answer);
          return undefined;
        }
        const body: unknown = await answer.json().catch(() => undefined);
        if (late()) {
          return undefined;
        }
        return realtimeAcceptanceSchema.safeParse(body).data?.acceptanceID;
      }
      if (answer.failure !== "responseLost" && answer.failure !== "streamBroken") {
        return undefined;
      }
      await new Promise((resolve) => setTimeout(resolve, resendStartMs));
    }
    return undefined;
  } finally {
    clearTimeout(captureTimer);
    clearTimeout(sentTimer);
  }
}

/*
 * Prepares the realtime part of a dictation (ADR 0005, Start): the PCM
 * capture starts on the given stream and its chunks are kept, and begin()
 * sends the start once the caller's clip records too. On acceptance the
 * caller drops its clip and the kept chunks go out; otherwise the dictation
 * ID gets a DELETE, the chunks are dropped and onGiveUp hands the dictation
 * back to the clip, naming the abandoned ID, or with the reset of a spent
 * daily allowance, which no clip can use. A stop ends the capture, takes
 * its last chunk and, once accepted, sends the stop. When the capture could
 * not take every frame, the final text ends as a failure with
 * captureIncomplete, so that it stays not confirmed. The answer is
 * undefined when the PCM capture cannot start or the signal aborts its
 * setup; the stream then stays live for the caller.
 */
export async function prepareRealtimeCapture(target: Omit<RealtimeTarget, "dictationID">, stream: MediaStream, start: DictationStart, callbacks: RealtimeCallbacks, signal: AbortSignal): Promise<RealtimeCapture | undefined> {
  const realtimeTarget: RealtimeTarget = { ...target, dictationID: crypto.randomUUID() };
  let acceptedDictation: AcceptedDictation | undefined;
  const uploader = createChunkUploader({ onFailed: (failure) => acceptedDictation?.uploadFailed(failure) });
  const pcm = await startPcmCapture(stream, (bytes, capturedAt) => uploader.push(bytes, capturedAt), signal).catch(() => undefined);
  if (!pcm) {
    uploader.close();
    return undefined;
  }
  const captureStartedAt = Date.now();
  const pending = new AbortController();
  let begun = false;
  let handedBack = false;
  let finishing: Promise<void> | undefined;
  let captureComplete = true;
  const endCapture = () => {
    if (handedBack) {
      return;
    }
    if (!finishing) {
      finishing = pcm.finish().then((complete) => {
        captureComplete = complete;
      });
      callbacks.onStopping();
    }
    const running = acceptedDictation;
    if (running) {
      void finishing.then(() => running.stop());
    }
  };
  const accepted = (answer: string | BudgetSpent | undefined) => {
    if (pending.signal.aborted) {
      return;
    }
    if (typeof answer !== "string") {
      pending.abort();
      handedBack = true;
      sendDelete(realtimeTarget);
      pcm.release();
      uploader.close();
      callbacks.onGiveUp(realtimeTarget.dictationID, answer);
      return;
    }
    const acceptanceID = answer;
    acceptedDictation = followAcceptedDictation(realtimeTarget, acceptanceID, uploader, { onText: callbacks.onText, onStopNeeded: endCapture });
    void acceptedDictation.ended.then((end) => {
      pcm.release();
      if (end.kind === "final" && !captureComplete) {
        callbacks.onEnd({ kind: "failed", text: end.text, reason: "captureIncomplete", retryAt: end.retryAt });
        return;
      }
      callbacks.onEnd(end);
    });
    callbacks.onAccepted();
    if (finishing) {
      endCapture();
    }
  };
  return {
    begin: () => {
      begun = true;
      void requestAcceptance(realtimeTarget, start, captureStartedAt, pending.signal).then(accepted);
    },
    level: pcm.level,
    stop: endCapture,
    cancel: () => {
      if (handedBack) {
        return;
      }
      pcm.release();
      if (acceptedDictation) {
        acceptedDictation.cancel();
        return;
      }
      if (!pending.signal.aborted) {
        pending.abort();
        uploader.close();
        if (begun) {
          sendDelete(realtimeTarget);
        }
      }
    },
  };
}
