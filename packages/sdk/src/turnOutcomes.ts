import type { ConversationRecord } from "@usewisp/embed-protocol/conversation";
import { interrupted, storedFailureEndedBy } from "./turnStream.js";
import type { TurnEnd, TurnOutcome } from "./turnStream.js";

/*
 * Answers what a Turn, known by its message id, stored: its answer, its
 * failure with any partial text, or the round of calls it ended on while that
 * round is still outstanding, marked recovered so no handler runs for it. A
 * Turn that stored nothing after its opening, or whose round another page
 * already answered, was interrupted.
 */
export function storedOutcome(record: ConversationRecord | undefined, messageID: string): TurnEnd {
  const terminal = record?.entries.findLast((entry) => entry.messageID === messageID && entry.kind !== "endUserMessage" && entry.kind !== "toolResults");
  if (terminal?.kind === "assistantMessage") {
    return { status: "completed", text: terminal.text };
  }
  if (terminal?.kind === "turnFailed") {
    const failed: TurnOutcome = { status: "failed", reason: terminal.reason, endedBy: storedFailureEndedBy(terminal.reason) };
    if (terminal.detail) {
      failed.detail = terminal.detail;
    }
    if (terminal.partialText !== undefined) {
      failed.partialText = terminal.partialText;
    }
    return failed;
  }
  if (terminal?.kind === "toolCalls" && terminal.outstanding) {
    return { status: "toolResultsRequired", turnID: terminal.turnID, calls: terminal.calls, recovered: true };
  }
  return interrupted;
}
