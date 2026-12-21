import { autoStopMs, budgetRetryAt, dictationAnswerSchema, dictationPath, dictationRefusalSchema, dictationRetrySeconds, maxClipSeconds, minClipMs } from "@usewisp/embed-protocol/dictation";
import type { DictationRefusal } from "@usewisp/embed-protocol/dictation";
import { readCapabilities } from "./capabilities.js";
import { prepareRealtimeCapture, realtimeStartOf } from "./realtimeCapture.js";
import type { DictationStart, RealtimeCapture } from "./realtimeCapture.js";
import type { RealtimeEnd, RealtimeEndReason } from "./acceptedDictation.js";
import { recordingFormat, requestMicrophone, startRecording } from "./recorder.js";
import type { Clip, Recording } from "./recorder.js";
import { isResponse } from "./transport.js";
import type { Transport } from "./transport.js";

export type DictationState = "idle" | "starting" | "recording" | "transcribing";

export type DictationFailure = DictationRefusal | "clipTooShort" | "microphoneDenied" | "unsupported" | "failed";

export type DictationResult = { kind: "text"; text: string; confirmed: boolean; reason?: RealtimeEndReason; retryAt?: string } | { kind: "refused"; reason: DictationFailure; retryAt?: string };

export interface DictationSnapshot {
  state: DictationState;
  level: number;
  partialText?: string;
  result?: DictationResult;
}

export type { DictationStart };

export interface Dictation {
  start: (() => Promise<void>) & ((options?: DictationStart) => Promise<void>);
  stop: () => void;
  cancel: () => void;
  getSnapshot: () => DictationSnapshot;
  subscribe: (listener: () => void) => () => void;
}

const levelIntervalMs = 66;

function stopTracks(stream: MediaStream | undefined): void {
  for (const track of stream?.getTracks() ?? []) {
    track.stop();
  }
}

async function resultOf(answer: Awaited<ReturnType<Transport["send"]>>): Promise<DictationResult> {
  if (!isResponse(answer)) {
    return { kind: "refused", reason: "failed" };
  }
  const arrivedAt = Date.now();
  const body: unknown = await answer.json().catch(() => undefined);
  if (answer.status === 200) {
    const parsed = dictationAnswerSchema.safeParse(body);
    if (parsed.success) {
      return { kind: "text", text: parsed.data.text, confirmed: true };
    }
    return { kind: "refused", reason: "failed" };
  }
  const code = dictationRefusalSchema.safeParse(body).data?.error;
  if (code === "dictationBudgetExhausted") {
    return refusedUntil(code, budgetRetryAt(body, answer.headers.get("retry-after"), arrivedAt));
  }
  if (code === "busy") {
    const seconds = dictationRetrySeconds(answer.headers.get("retry-after"), arrivedAt);
    if (seconds === undefined) {
      return { kind: "refused", reason: "busy" };
    }
    return { kind: "refused", reason: "busy", retryAt: new Date(arrivedAt + seconds * 1000).toISOString() };
  }
  return { kind: "refused", reason: code ?? "failed" };
}

export function refusedUntil(reason: DictationFailure, retryAt: string | undefined): DictationResult {
  if (retryAt === undefined) {
    return { kind: "refused", reason };
  }
  return { kind: "refused", reason, retryAt };
}

function resultOfRealtime(end: RealtimeEnd): DictationResult {
  const result: Extract<DictationResult, { kind: "text" }> = { kind: "text", text: end.text, confirmed: false };
  if (end.kind === "final") {
    result.confirmed = end.confirmed;
  } else {
    result.reason = end.reason;
  }
  if (end.retryAt !== undefined) {
    result.retryAt = end.retryAt;
  }
  return result;
}

/*
 * One dictation at a time for a client. start() reads the Assistant's
 * capabilities, then asks for the microphone, then records; stop() ends the
 * recording, refuses a clip under minClipMs or over maxClipSeconds without
 * sending it, and otherwise sends the whole clip and keeps the text or the
 * refusal as the result. A recording stops by itself at autoStopMs. Every
 * step checks it still belongs to the current generation, so cancel() and
 * close() make late grants, stop events and answers no-ops: a late stream
 * is stopped at once, a granted stream whose setup is under way is stopped
 * and its AudioContext closed at once, and a request under way is aborted.
 *
 * With a language and a room that the Assistant takes in realtime, the
 * clip records on a clone of the stream while the realtime part starts on
 * the stream itself. Until the service accepts, the clip goes on; on
 * acceptance it is dropped and the dictation has no time limit, its partial
 * text in the snapshot. When the realtime start gives up, the clip goes on
 * under the clip limits and its request names the abandoned dictation ID,
 * except when the Assistant's daily allowance of seconds is spent: the
 * recording then ends and the result is that refusal with its reset.
 */
export function createDictation(transport: Transport, assistantID: string): Dictation & { close: () => void } {
  let snapshot: DictationSnapshot = { state: "idle", level: 0 };
  let generation = 0;
  let recording: Recording | undefined;
  let request: AbortController | undefined;
  let realtime: RealtimeCapture | undefined;
  let setup: AbortController | undefined;
  let timers: ReturnType<typeof setTimeout>[] = [];
  const listeners = new Set<() => void>();
  const publish = (next: DictationSnapshot) => {
    snapshot = next;
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        globalThis.reportError?.(error);
      }
    }
  };
  const clearTimers = () => {
    for (const timer of timers) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    timers = [];
  };
  const finish = (mine: number, result: DictationResult) => {
    if (mine === generation) {
      clearTimers();
      recording = undefined;
      request = undefined;
      realtime = undefined;
      setup = undefined;
      publish({ state: "idle", level: 0, result });
    }
  };
  const upload = async (mine: number, clip: Clip, replaces: string | undefined) => {
    if (clip.durationMs < minClipMs) {
      finish(mine, { kind: "refused", reason: "clipTooShort" });
      return;
    }
    if (clip.durationMs > maxClipSeconds * 1000) {
      finish(mine, { kind: "refused", reason: "clipTooLong" });
      return;
    }
    const controller = new AbortController();
    request = controller;
    publish({ state: "transcribing", level: 0 });
    const answer = await transport.send(dictationPath(assistantID, replaces), { method: "POST", body: clip.blob, contentType: clip.mediaType, signal: controller.signal });
    if (mine === generation) {
      finish(mine, await resultOf(answer));
    }
  };
  const cancel = () => {
    generation += 1;
    clearTimers();
    recording?.release();
    recording = undefined;
    realtime?.cancel();
    realtime = undefined;
    setup?.abort();
    setup = undefined;
    request?.abort();
    request = undefined;
    if (snapshot.state !== "idle" || snapshot.level !== 0 || snapshot.result) {
      publish({ state: "idle", level: 0 });
    }
  };
  return {
    start: async (options?: DictationStart) => {
      if (snapshot.state !== "idle") {
        return;
      }
      generation += 1;
      const mine = generation;
      publish({ state: "starting", level: 0 });
      const capabilities = await readCapabilities(transport, assistantID).catch(() => undefined);
      if (mine !== generation) {
        return;
      }
      if (!capabilities) {
        finish(mine, { kind: "refused", reason: "failed" });
        return;
      }
      if (!capabilities.dictation) {
        finish(mine, { kind: "refused", reason: "dictationOff" });
        return;
      }
      const realtimeStart = realtimeStartOf(capabilities, options);
      const format = recordingFormat();
      if (!format) {
        finish(mine, { kind: "refused", reason: "unsupported" });
        return;
      }
      const stream = await requestMicrophone().catch(() => undefined);
      if (mine !== generation) {
        stopTracks(stream);
        return;
      }
      if (!stream) {
        finish(mine, { kind: "refused", reason: "microphoneDenied" });
        return;
      }
      const settingUp = new AbortController();
      setup = settingUp;
      settingUp.signal.addEventListener("abort", () => stopTracks(stream));
      let started: Recording | undefined;
      let outcome: "clip" | "pending" | "accepted" = "clip";
      let replaces: string | undefined;
      let heldClip: Clip | undefined;
      const sendClip = (clip: Clip) => {
        clearTimers();
        recording = undefined;
        void upload(mine, clip, replaces);
      };
      let capture: RealtimeCapture | undefined;
      if (realtimeStart) {
        capture = await prepareRealtimeCapture({ transport, assistantID }, stream, realtimeStart, {
          onAccepted: () => {
            if (mine !== generation) {
              return;
            }
            outcome = "accepted";
            clearTimeout(autoStop);
            started?.release();
            recording = undefined;
            publish({ ...snapshot, partialText: "" });
          },
          onText: (text) => {
            if (mine === generation) {
              publish({ ...snapshot, partialText: text });
            }
          },
          onStopping: () => {
            if (mine === generation) {
              publish({ ...snapshot, state: "transcribing", level: 0 });
            }
          },
          onEnd: (end) => finish(mine, resultOfRealtime(end)),
          onGiveUp: (dictationID, budgetSpent) => {
            if (mine !== generation) {
              return;
            }
            if (budgetSpent) {
              started?.release();
              finish(mine, refusedUntil("dictationBudgetExhausted", budgetSpent.retryAt));
              return;
            }
            outcome = "clip";
            replaces = dictationID;
            realtime = undefined;
            if (heldClip) {
              sendClip(heldClip);
            }
          },
        }, settingUp.signal);
        if (mine !== generation) {
          capture?.cancel();
          stopTracks(stream);
          return;
        }
      }
      try {
        let clipStream = stream;
        if (capture) {
          clipStream = stream.clone();
        }
        started = startRecording(clipStream, format);
      } catch {
        capture?.cancel();
        if (capture) {
          stopTracks(stream);
        }
        finish(mine, { kind: "refused", reason: "failed" });
        return;
      }
      const clipRecording = started;
      recording = clipRecording;
      setup = undefined;
      const autoStop = setTimeout(() => clipRecording.stop(), autoStopMs);
      timers.push(autoStop);
      realtime = capture;
      if (capture) {
        outcome = "pending";
      }
      timers.push(setInterval(() => {
        if (mine === generation && snapshot.state === "recording") {
          publish({ ...snapshot, level: (realtime ?? clipRecording).level() });
        }
      }, levelIntervalMs));
      void clipRecording.stopped.then((clip) => {
        if (mine !== generation || outcome === "accepted") {
          return;
        }
        if (outcome === "pending") {
          heldClip = clip;
          return;
        }
        sendClip(clip);
      });
      publish({ state: "recording", level: 0 });
      capture?.begin();
    },
    stop: () => {
      realtime?.stop();
      recording?.stop();
    },
    cancel,
    close: cancel,
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
