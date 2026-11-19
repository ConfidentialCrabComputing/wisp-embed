import { readSSE } from "@wisp-embed/protocol/sse";
import { knownKinds, sequencedEventSchema, turnEventSchema } from "@wisp-embed/protocol/turn";
import type { LimitScope, OpenTurn, StreamFailureReason, ToolCall, TurnEvent } from "@wisp-embed/protocol/turn";
import { parseJSON } from "./channelService.js";
import { failureFromError, RequestFailed } from "./transport.js";
import type { LocalFailureReason } from "./transport.js";

export type TurnOutcome =
  | { status: "completed"; text: string }
  | { status: "failed"; reason: StreamFailureReason | LocalFailureReason; httpStatus?: number; code?: string; retryAt?: string }
  | { status: "limit"; scope: LimitScope; retryAt: string };

export type TurnEnd = TurnOutcome | { status: "toolResultsRequired"; turnID: string; calls: ToolCall[] };

export function failedOutcome(failure: RequestFailed): TurnOutcome {
  const outcome: Extract<TurnOutcome, { status: "failed" }> = { status: "failed", reason: failure.reason, httpStatus: failure.httpStatus };
  if (failure.code !== undefined) {
    outcome.code = failure.code;
  }
  if (failure.retryAt !== undefined) {
    outcome.retryAt = failure.retryAt;
  }
  return outcome;
}

export const aborted: TurnOutcome = { status: "failed", reason: "aborted" };

const streamBroken: TurnOutcome = { status: "failed", reason: "streamBroken" };

export function failedSendOutcome(error: unknown): TurnOutcome {
  if (error instanceof RequestFailed) {
    return failedOutcome(error);
  }
  throw error;
}

const protocolError: TurnOutcome = { status: "failed", reason: "protocolError" };

/*
 * Reads one Turn's stream until its terminal event, gathering the answer's
 * text and the Client Tool calls it ends on. Sequence numbers must strictly
 * increase and equal the SSE id; unknown kinds are skipped so a newer service
 * stays readable. A Turn refused by a limit is that one event, numbered 1. A
 * stream that ends before the terminal event is a broken stream, and one that
 * fails is reported by its cause (streamBroken, responseLost or aborted), with
 * the Turn it had started so the caller can recover the stored outcome;
 * errors thrown by onEvent reach the caller.
 */
export async function readTurn(body: ReadableStream<Uint8Array>, onEvent: ((event: TurnEvent) => void) | undefined): Promise<{ outcome: TurnEnd; started?: OpenTurn }> {
  const frames = readSSE(body);
  let lastSeq = 0;
  let text = "";
  let started: OpenTurn | undefined;
  const calls: ToolCall[] = [];
  try {
    for (;;) {
      let next: IteratorResult<{ data: string; eventID?: string }>;
      try {
        next = await frames.next();
      } catch (error) {
        return { outcome: failedOutcome(failureFromError(error)), started };
      }
      if (next.done) {
        return { outcome: streamBroken, started };
      }
      const payload = parseJSON(next.value.data);
      const sequenced = sequencedEventSchema.safeParse(payload);
      if (!sequenced.success || sequenced.data.seq <= lastSeq || next.value.eventID !== String(sequenced.data.seq)) {
        return { outcome: protocolError };
      }
      lastSeq = sequenced.data.seq;
      if (!knownKinds.includes(sequenced.data.kind)) {
        continue;
      }
      const event = turnEventSchema.safeParse(payload);
      if (!event.success) {
        return { outcome: protocolError };
      }
      const startsNow = event.data.kind === "turn.started";
      const alreadyStarted = started !== undefined;
      const limited = event.data.kind === "turn.limit";
      if ((limited && (alreadyStarted || event.data.seq !== 1)) || (!limited && startsNow === alreadyStarted)) {
        return { outcome: protocolError };
      }
      onEvent?.(event.data);
      if (event.data.kind === "turn.limit") {
        return { outcome: { status: "limit", scope: event.data.scope, retryAt: event.data.retryAt } };
      }
      if (event.data.kind === "turn.started") {
        started = { turnID: event.data.turnID, expiresAt: event.data.expiresAt };
      }
      if (event.data.kind === "text.delta") {
        text += event.data.text;
      }
      if (event.data.kind === "tool.call") {
        const { seq: _seq, kind: _kind, ...call } = event.data;
        calls.push(call);
      }
      if (event.data.kind === "turn.toolResultsRequired") {
        if (calls.length === 0 || !started) {
          return { outcome: protocolError };
        }
        return { outcome: { status: "toolResultsRequired", turnID: started.turnID, calls } };
      }
      if (event.data.kind === "turn.completed") {
        return { outcome: { status: "completed", text } };
      }
      if (event.data.kind === "turn.failed") {
        return { outcome: { status: "failed", reason: event.data.failure.reason } };
      }
    }
  } finally {
    await frames.return(undefined);
  }
}
