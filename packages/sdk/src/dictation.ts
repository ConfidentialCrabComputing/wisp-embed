import { autoStopMs, dictationAnswerSchema, dictationPath, dictationRefusalSchema, dictationRetrySeconds, maxClipSeconds, minClipMs } from "@usewisp/embed-protocol/dictation";
import type { DictationRefusal } from "@usewisp/embed-protocol/dictation";
import { readCapabilities } from "./capabilities.js";
import { recordingFormat, requestMicrophone, startRecording } from "./recorder.js";
import type { Clip, Recording } from "./recorder.js";
import { isResponse } from "./transport.js";
import type { Transport } from "./transport.js";

export type DictationState = "idle" | "starting" | "recording" | "transcribing";

export type DictationFailure = DictationRefusal | "clipTooShort" | "microphoneDenied" | "unsupported" | "failed";

export type DictationResult = { kind: "text"; text: string } | { kind: "refused"; reason: DictationFailure; retryAt?: string };

export interface DictationSnapshot {
  state: DictationState;
  level: number;
  result?: DictationResult;
}

export interface Dictation {
  start: () => Promise<void>;
  stop: () => void;
  cancel: () => void;
  getSnapshot: () => DictationSnapshot;
  subscribe: (listener: () => void) => () => void;
}

const levelIntervalMs = 66;

async function resultOf(answer: Awaited<ReturnType<Transport["send"]>>): Promise<DictationResult> {
  if (!isResponse(answer)) {
    return { kind: "refused", reason: "failed" };
  }
  const arrivedAt = Date.now();
  const body: unknown = await answer.json().catch(() => undefined);
  if (answer.status === 200) {
    const parsed = dictationAnswerSchema.safeParse(body);
    if (parsed.success) {
      return { kind: "text", text: parsed.data.text };
    }
    return { kind: "refused", reason: "failed" };
  }
  const code = dictationRefusalSchema.safeParse(body).data?.error;
  if (code === "busy") {
    const seconds = dictationRetrySeconds(answer.headers.get("retry-after"), arrivedAt);
    if (seconds === undefined) {
      return { kind: "refused", reason: "busy" };
    }
    return { kind: "refused", reason: "busy", retryAt: new Date(arrivedAt + seconds * 1000).toISOString() };
  }
  return { kind: "refused", reason: code ?? "failed" };
}

/*
 * One dictation at a time for a client. start() reads the Assistant's
 * capabilities, then asks for the microphone, then records; stop() ends the
 * recording, refuses a clip under minClipMs or over maxClipSeconds without
 * sending it, and otherwise sends the whole clip and keeps the text or the
 * refusal as the result. A recording stops by itself at autoStopMs. Every
 * step checks it still belongs to the current generation, so cancel() and
 * close() make late grants, stop events and answers no-ops: a late stream
 * is stopped at once, and a request under way is aborted.
 */
export function createDictation(transport: Transport, assistantID: string): Dictation & { close: () => void } {
  let snapshot: DictationSnapshot = { state: "idle", level: 0 };
  let generation = 0;
  let recording: Recording | undefined;
  let request: AbortController | undefined;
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
      publish({ state: "idle", level: 0, result });
    }
  };
  const upload = async (mine: number, clip: Clip) => {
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
    const answer = await transport.send(dictationPath(assistantID), { method: "POST", body: clip.blob, contentType: clip.mediaType, signal: controller.signal });
    if (mine === generation) {
      finish(mine, await resultOf(answer));
    }
  };
  const cancel = () => {
    generation += 1;
    clearTimers();
    recording?.release();
    recording = undefined;
    request?.abort();
    request = undefined;
    if (snapshot.state !== "idle" || snapshot.level !== 0 || snapshot.result) {
      publish({ state: "idle", level: 0 });
    }
  };
  return {
    start: async () => {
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
      const format = recordingFormat();
      if (!format) {
        finish(mine, { kind: "refused", reason: "unsupported" });
        return;
      }
      const stream = await requestMicrophone().catch(() => undefined);
      if (mine !== generation) {
        for (const track of stream?.getTracks() ?? []) {
          track.stop();
        }
        return;
      }
      if (!stream) {
        finish(mine, { kind: "refused", reason: "microphoneDenied" });
        return;
      }
      let started: Recording;
      try {
        started = startRecording(stream, format);
      } catch {
        finish(mine, { kind: "refused", reason: "failed" });
        return;
      }
      recording = started;
      timers.push(setInterval(() => {
        if (mine === generation && snapshot.state === "recording") {
          publish({ state: "recording", level: started.level() });
        }
      }, levelIntervalMs));
      timers.push(setTimeout(() => started.stop(), autoStopMs));
      void started.stopped.then((clip) => {
        if (mine === generation) {
          clearTimers();
          recording = undefined;
          void upload(mine, clip);
        }
      });
      publish({ state: "recording", level: 0 });
    },
    stop: () => {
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
