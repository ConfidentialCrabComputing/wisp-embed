import { conversationPath, conversationRecordSchema } from "@wisp-embed/protocol/conversation";
import type { ConversationRecord } from "@wisp-embed/protocol/conversation";
import { turnPath } from "@wisp-embed/protocol/turn";
import type { OpenTurn, TurnEvent } from "@wisp-embed/protocol/turn";
import { anySignal, expectOK, isResponse, parsed, failureOf, RequestFailed } from "./transport.js";
import type { Transport } from "./transport.js";
import { connectionLost, readTurn } from "./turnStream.js";
import type { TurnOutcome } from "./turnStream.js";

export interface SendOptions {
  onEvent?: (event: TurnEvent) => void;
  signal?: AbortSignal;
}

export interface Conversation {
  conversationID: string;
  sendMessage: (text: string, options?: SendOptions) => Promise<TurnOutcome>;
  read: () => Promise<ConversationRecord>;
}

const firstPollMs = 500;
const longestPollMs = 2_000;
const readTimeoutMs = 10_000;

function failedOutcome(failure: RequestFailed): TurnOutcome {
  return { status: "failed", reason: failure.reason, httpStatus: failure.httpStatus };
}

function isRetryable(failure: RequestFailed): boolean {
  return failure.reason === "connectionLost" || (failure.httpStatus ?? 0) >= 500;
}

function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

function readBudget(leaseLeft: number): number {
  if (leaseLeft <= 0) {
    return readTimeoutMs;
  }
  return Math.min(readTimeoutMs, leaseLeft);
}

/*
 * Waits for the stored outcome of a Turn whose stream was lost: re-reads the
 * Conversation while that Turn still holds it, and resolves from its terminal
 * entry. A Turn that let go without one, a deleted Conversation, another
 * refusal, the caller's abort, a closed client or the lease's expiry, by the
 * browser's clock, end the wait; lost connections and 5xx answers are read
 * again. The first read always happens, so a browser clock ahead of the
 * service's cannot skip it; each read and pause stays within ten seconds and,
 * while any is left, the lease. Nothing is resent.
 */
async function recover(read: (signal?: AbortSignal) => Promise<ConversationRecord>, started: OpenTurn, closing: AbortSignal, signal: AbortSignal | undefined): Promise<TurnOutcome> {
  const leaseEndsAt = Date.parse(started.expiresAt);
  const stopped = anySignal(closing, signal);
  for (let wait = firstPollMs, first = true; ; wait = Math.min(wait * 2, longestPollMs), first = false) {
    const left = leaseEndsAt - Date.now();
    if (stopped.aborted || (!first && left <= 0)) {
      return connectionLost;
    }
    let record: ConversationRecord | undefined;
    try {
      record = await read(anySignal(AbortSignal.timeout(readBudget(left)), signal));
    } catch (error) {
      if (!(error instanceof RequestFailed)) {
        throw error;
      }
      if (!isRetryable(error)) {
        return failedOutcome(error);
      }
    }
    const terminal = record?.entries.find((entry) => entry.turnID === started.turnID && entry.kind !== "endUserMessage");
    if (terminal?.kind === "assistantMessage") {
      return { status: "completed", text: terminal.text };
    }
    if (terminal?.kind === "turnFailed") {
      return { status: "failed", reason: terminal.reason };
    }
    if (record && record.openTurn?.turnID !== started.turnID) {
      return connectionLost;
    }
    await pause(Math.min(wait, leaseEndsAt - Date.now()), stopped);
  }
}

export function createConversationHandle(transport: Transport, assistantID: string, conversationID: string): Conversation {
  const read = async (signal?: AbortSignal): Promise<ConversationRecord> => {
    const response = await expectOK(await transport.send(conversationPath(assistantID, conversationID), { method: "GET", signal }), 200);
    return parsed(response, conversationRecordSchema);
  };
  return {
    conversationID,
    read: () => read(),
    sendMessage: async (text, options = {}) => {
      const answer = await transport.send(turnPath(assistantID, conversationID), {
        method: "POST",
        body: JSON.stringify({ message: { text } }),
        accept: "text/event-stream",
        signal: options.signal,
      });
      if (!isResponse(answer) || !answer.ok || !answer.body) {
        return failedOutcome(await failureOf(answer));
      }
      const streamed = await readTurn(answer.body, options.onEvent);
      if (streamed.started) {
        return recover(read, streamed.started, transport.closing, options.signal);
      }
      return streamed.outcome;
    },
  };
}
