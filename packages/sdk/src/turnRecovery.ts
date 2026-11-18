import type { ConversationRecord } from "@wisp-embed/protocol/conversation";
import type { OpenTurn } from "@wisp-embed/protocol/turn";
import { anySignal, RequestFailed } from "./transport.js";
import { connectionLost, failedOutcome } from "./turnStream.js";
import type { TurnEnd } from "./turnStream.js";

export type Read = (signal?: AbortSignal) => Promise<ConversationRecord>;

const terminalKinds: readonly string[] = ["assistantMessage", "toolCalls", "turnFailed"];

const firstPollMs = 500;
const longestPollMs = 2_000;
const readTimeoutMs = 10_000;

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
 * entry. Calls it ended on are returned only while they are still
 * outstanding. A Turn that let go without one, a deleted Conversation, another
 * refusal, the caller's abort, a closed client or the lease's expiry, by the
 * browser's clock, end the wait; lost connections and 5xx answers are read
 * again. The first read always happens, so a browser clock ahead of the
 * service's cannot skip it; each read and pause stays within ten seconds and,
 * while any is left, the lease. Nothing is resent.
 */
export async function recover(read: Read, started: OpenTurn, closing: AbortSignal, signal: AbortSignal | undefined): Promise<TurnEnd> {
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
    const terminal = record?.entries.find((entry) => entry.turnID === started.turnID && terminalKinds.includes(entry.kind));
    if (terminal?.kind === "assistantMessage") {
      return { status: "completed", text: terminal.text };
    }
    if (terminal?.kind === "toolCalls" && terminal.outstanding) {
      return { status: "toolResultsRequired", turnID: started.turnID, calls: terminal.calls };
    }
    if (terminal?.kind === "toolCalls") {
      return connectionLost;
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
