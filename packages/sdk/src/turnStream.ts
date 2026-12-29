import { readSSE } from "@usewisp/embed-protocol/sse";
import { knownKinds, sequencedEventSchema, turnEventSchema } from "@usewisp/embed-protocol/turn";
import type { LimitScope, ModelFailureDetail, StartedTurn, StreamFailureReason, ToolCall, ToolResult, TurnEvent } from "@usewisp/embed-protocol/turn";
import { parseJSON } from "./channelService.js";
import { failureFromError, RequestFailed } from "./transport.js";
import type { LocalFailureReason } from "./transport.js";

export type TurnOutcome =
  | { status: "completed"; text: string }
  | { status: "failed"; reason: StreamFailureReason | LocalFailureReason; detail?: ModelFailureDetail; httpStatus?: number; code?: string; retryAt?: string; partialText?: string; cause?: unknown }
  | { status: "limit"; scope: LimitScope; retryAt: string };

export type TurnEnd = TurnOutcome | { status: "toolResultsRequired"; turnID: string; calls: ToolCall[]; recovered?: true };

export type ConversationEvent = TurnEvent | { kind: "turn.unfinished" } | { kind: "turn.sending"; messageID: string } | { kind: "tool.results"; turnID: string; results: ToolResult[]; recovered?: true };

export const interrupted: TurnOutcome = { status: "failed", reason: "interrupted" };

export function withPartialText<End extends TurnEnd>(end: End, text: string | undefined): End {
  if (end.status !== "failed" || end.partialText || !text) {
    return end;
  }
  return { ...end, partialText: text };
}

export function failedOutcome(failure: RequestFailed): TurnOutcome {
  const outcome: Extract<TurnOutcome, { status: "failed" }> = { status: "failed", reason: failure.reason, httpStatus: failure.httpStatus };
  if (failure.code !== undefined) {
    outcome.code = failure.code;
  }
  if (failure.retryAt !== undefined) {
    outcome.retryAt = failure.retryAt;
  }
  if (failure.cause !== undefined) {
    outcome.cause = failure.cause;
  }
  return outcome;
}

export const aborted: TurnOutcome = { status: "failed", reason: "aborted" };
export const cancelledBeforeSending: TurnOutcome = { status: "failed", reason: "cancelled" };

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
 * the Turn it had started; a failed Turn keeps the text it streamed before
 * failing as partial text. Errors thrown by onEvent reach the caller.
 */
export async function readTurn(body: ReadableStream<Uint8Array>, onEvent: ((event: TurnEvent) => void) | undefined): Promise<{ outcome: TurnEnd }> {
  const frames = readSSE(body);
  let lastSeq = 0;
  let text = "";
  let started: StartedTurn | undefined;
  const calls: ToolCall[] = [];
  try {
    for (;;) {
      let next: IteratorResult<{ data: string; eventID?: string }>;
      try {
        next = await frames.next();
      } catch (error) {
        return { outcome: withPartialText(failedOutcome(failureFromError(error)), text) };
      }
      if (next.done) {
        return { outcome: withPartialText(streamBroken, text) };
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
        started = { turnID: event.data.turnID };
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
        const failed: TurnOutcome = { status: "failed", reason: event.data.failure.reason };
        if (event.data.failure.detail) {
          failed.detail = event.data.failure.detail;
        }
        if (text !== "") {
          failed.partialText = text;
        }
        return { outcome: failed };
      }
    }
  } finally {
    await frames.return(undefined);
  }
}
