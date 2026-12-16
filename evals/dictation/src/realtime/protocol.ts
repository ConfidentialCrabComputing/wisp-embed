import { z } from "zod";

export type RealtimeErrorKind = "timeout" | "upstreamClosed" | "upstreamError" | "malformedEvent" | "verification" | "network";

export class RealtimeError extends Error {
  sessionID: string | null = null;

  constructor(
    readonly kind: RealtimeErrorKind,
    message: string,
  ) {
    super(message);
  }
}

export interface RealtimeSocket {
  send: (text: string) => void;
  onMessage: (listener: (text: string) => void) => void;
  onClose: (listener: (code: number, reason: string) => void) => void;
  onError: (listener: (error: Error) => void) => void;
  close: () => void;
}

export interface SessionUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface SessionResult {
  sessionID: string;
  text: string;
  deltas: number;
  connectMs: number;
  firstDeltaMs: number | null;
  endToDoneMs: number;
  wallMs: number;
  usage: SessionUsage | null;
}

export interface SessionOptions {
  model: string;
  timeoutMs: number;
  now: () => number;
  startedAt?: number;
  onDelta?: (delta: string) => void;
  classifyError?: (error: Error) => RealtimeErrorKind;
}

const eventSchema = z.looseObject({ type: z.string() });

const createdSchema = z.looseObject({ type: z.literal("session.created"), id: z.string() });

const deltaSchema = z.looseObject({ type: z.literal("transcription.delta"), delta: z.string() });

const doneSchema = z.looseObject({
  type: z.literal("transcription.done"),
  text: z.string(),
  usage: z.looseObject({ prompt_tokens: z.number().int().nonnegative(), completion_tokens: z.number().int().nonnegative() }).nullish(),
});

const errorEventSchema = z.looseObject({ type: z.literal("error"), error: z.unknown().optional(), code: z.unknown().optional() });

type Done = z.infer<typeof doneSchema>;

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

function parsed<T>(schema: z.ZodType<T>, event: unknown, type: string): T {
  const result = schema.safeParse(event);
  if (!result.success) {
    throw new RealtimeError("malformedEvent", `A ${type} event did not match its shape`);
  }
  return result.data;
}

/*
 * Drives one transcription session of the vLLM realtime dialect that Tinfoil
 * serves for voxtral-mini-4b-realtime: wait for session.created, name the
 * model, commit once to start generation, append every chunk the audio
 * source yields, then commit with final and wait for transcription.done.
 * An error event, a malformed event, a socket error or close before done, or
 * the deadline ends the session with a RealtimeError, and the audio source
 * stops at once. The socket is always closed and the deadline cleared.
 */
export async function runSession(socket: RealtimeSocket, audio: AsyncIterable<Buffer>, options: SessionOptions): Promise<SessionResult> {
  const startedAt = options.startedAt ?? options.now();
  const created = deferred<string>();
  let knownSessionID: string | null = null;
  const done = deferred<Done>();
  const failed = deferred<never>();
  let failure: RealtimeError | undefined;
  let connectedAt = startedAt;
  let firstAudioAt: number | undefined;
  let firstDeltaAt: number | undefined;
  let deltas = 0;
  let finalSent = false;
  let doneReceived = false;
  const fail = (error: RealtimeError) => {
    if (failure) {
      return;
    }
    failure = error;
    created.reject(error);
    done.reject(error);
    failed.reject(error);
  };
  socket.onMessage((text) => {
    try {
      let event: unknown;
      try {
        event = JSON.parse(text);
      } catch {
        throw new RealtimeError("malformedEvent", "An event was not JSON");
      }
      const type = parsed(eventSchema, event, "realtime").type;
      if (type === "session.created") {
        connectedAt = options.now();
        knownSessionID = parsed(createdSchema, event, type).id;
        created.resolve(knownSessionID);
      }
      if (type === "transcription.delta") {
        const delta = parsed(deltaSchema, event, type).delta;
        if (delta !== "") {
          deltas += 1;
          firstDeltaAt ??= options.now();
          options.onDelta?.(delta);
        }
      }
      if (type === "transcription.done" && !finalSent) {
        throw new RealtimeError("upstreamError", "transcription.done arrived before the final commit");
      }
      if (type === "transcription.done") {
        doneReceived = true;
        done.resolve(parsed(doneSchema, event, type));
      }
      if (type === "error") {
        fail(new RealtimeError("upstreamError", JSON.stringify(parsed(errorEventSchema, event, type)).slice(0, 300)));
      }
    } catch (error) {
      if (error instanceof RealtimeError) {
        fail(error);
        return;
      }
      throw error;
    }
  });
  socket.onClose((code, reason) => {
    if (!doneReceived) {
      fail(new RealtimeError("upstreamClosed", `The socket closed (${code} ${reason}) before transcription.done`));
    }
  });
  socket.onError((error) => fail(new RealtimeError(options.classifyError?.(error) ?? "network", error.message)));
  const deadline = setTimeout(() => fail(new RealtimeError("timeout", `No transcription.done within ${options.timeoutMs} ms`)), options.timeoutMs);
  const iterator = audio[Symbol.asyncIterator]();
  try {
    const sessionID = await created.promise;
    socket.send(JSON.stringify({ type: "session.update", model: options.model }));
    socket.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
    for (;;) {
      const next = await Promise.race([iterator.next(), failed.promise]);
      if (next.done) {
        break;
      }
      firstAudioAt ??= options.now();
      socket.send(JSON.stringify({ type: "input_audio_buffer.append", audio: next.value.toString("base64") }));
    }
    const finalAt = options.now();
    socket.send(JSON.stringify({ type: "input_audio_buffer.commit", final: true }));
    finalSent = true;
    const finished = await done.promise;
    const doneAt = options.now();
    let firstDeltaMs: number | null = null;
    if (firstDeltaAt !== undefined && firstAudioAt !== undefined) {
      firstDeltaMs = firstDeltaAt - firstAudioAt;
    }
    let usage: SessionUsage | null = null;
    if (finished.usage) {
      usage = { promptTokens: finished.usage.prompt_tokens, completionTokens: finished.usage.completion_tokens };
    }
    return { sessionID, text: finished.text.trim(), deltas, connectMs: connectedAt - startedAt, firstDeltaMs, endToDoneMs: doneAt - finalAt, wallMs: doneAt - startedAt, usage };
  } finally {
    clearTimeout(deadline);
    if (failure) {
      failure.sessionID = knownSessionID;
      iterator.return?.().catch(() => undefined);
    }
    socket.close();
  }
}

export function roundedOrNull(milliseconds: number | null): number | null {
  if (milliseconds === null) {
    return null;
  }
  return Math.round(milliseconds);
}

export async function withDeadline<T>(work: Promise<T>, milliseconds: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RealtimeError("timeout", message)), milliseconds);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}
