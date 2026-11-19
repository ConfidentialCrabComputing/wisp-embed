import type { ConversationRecord } from "@wisp-embed/protocol/conversation";
import type { OpenTurn } from "@wisp-embed/protocol/turn";
import { anySignal, RequestFailed } from "./transport.js";
import { aborted, failedOutcome } from "./turnStream.js";
import type { TurnEnd } from "./turnStream.js";

export type Read = (signal?: AbortSignal) => Promise<ConversationRecord>;

const terminalKinds: readonly string[] = ["assistantMessage", "toolCalls", "turnFailed"];

const firstPollMs = 500;
const longestPollMs = 2_000;
const readTimeoutMs = 10_000;

function isRetryable(failure: RequestFailed, stopped: AbortSignal): boolean {
  const timedOut = failure.reason === "aborted" && !stopped.aborted;
  return timedOut || failure.reason === "responseLost" || failure.reason === "streamBroken" || (failure.reason === "refused" && (failure.httpStatus ?? 0) >= 500);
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
 * outstanding. The caller's abort or a closed client end the wait as
 * aborted; a Turn that let go without an outcome or the lease's expiry, by
 * the browser's clock, with the failure that lost the stream; a deleted
 * Conversation or another failure of a read with that failure. Lost
 * responses, broken streams, 5xx answers and reads that ran out of time are
 * read again. The first read always happens, so a browser clock
 * ahead of the service's cannot skip it; each read and pause stays within ten
 * seconds and, while any is left, the lease. Nothing is resent.
 */
export async function recover(read: Read, started: OpenTurn, lost: TurnEnd, closing: AbortSignal, signal: AbortSignal | undefined): Promise<TurnEnd> {
  const leaseEndsAt = Date.parse(started.expiresAt);
  const stopped = anySignal(closing, signal);
  for (let wait = firstPollMs, first = true; ; wait = Math.min(wait * 2, longestPollMs), first = false) {
    const left = leaseEndsAt - Date.now();
    if (stopped.aborted) {
      return aborted;
    }
    if (!first && left <= 0) {
      return lost;
    }
    let record: ConversationRecord | undefined;
    try {
      record = await read(anySignal(AbortSignal.timeout(readBudget(left)), signal));
    } catch (error) {
      if (!(error instanceof RequestFailed)) {
        throw error;
      }
      if (!isRetryable(error, stopped)) {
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
      return lost;
    }
    if (terminal?.kind === "turnFailed") {
      return { status: "failed", reason: terminal.reason };
    }
    if (record && record.openTurn?.turnID !== started.turnID) {
      return lost;
    }
    await pause(Math.min(wait, leaseEndsAt - Date.now()), stopped);
  }
}
