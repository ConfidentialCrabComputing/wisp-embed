import { turnCancelRequestSchema } from "@usewisp/embed-protocol/turn";
import type { TurnCancelResponse } from "@usewisp/embed-protocol/turn";
import type { Hono } from "hono";
import type pg from "pg";
import { requireSessionToken } from "./browserAccess.js";
import { entriesOf } from "./conversations.js";
import type { StoredEntry } from "./conversations.js";
import { parseUUID } from "./fieldSchemas.js";
import type { Environment, Http } from "./http.js";
import type { Keyring } from "./rootKey.js";
import { runningKey } from "./runningTurns.js";
import type { RunningTurns, TurnDecision } from "./runningTurns.js";

const cancelRoute = "/v1/assistants/:assistantID/conversations/:conversationID/turns/cancel";

const cancelBodyBytes = 1024;

/*
 * Answers what became of the Turn a message id opened, from the stored
 * entries: cancelled or finished once its outcome is stored, not running
 * while it has no opening or no outcome.
 */
function storedState(entries: StoredEntry[], messageID: string): TurnCancelResponse["state"] {
  const opening = entries.find((entry) => entry.messageID === messageID && (entry.content.kind === "endUserMessage" || entry.content.kind === "toolResults"));
  const outcome = entries.find((entry) => entry.turnID === opening?.turnID && entry.content.kind !== "endUserMessage" && entry.content.kind !== "toolResults");
  if (!outcome) {
    return "notRunning";
  }
  if (outcome.content.kind === "turnFailed" && outcome.content.reason === "cancelled") {
    return "cancelled";
  }
  return "finished";
}

/*
 * Cancels the Turn a message id names on an End User's Conversation, under
 * the Conversation's running lock. A running Turn with that message id is
 * aborted, and the answer waits for its settlement, which decides between
 * the cancellation and the outcome it already had. Otherwise the answer is
 * read from the stored entries: a message id whose Turn a billing refusal
 * took back is finished, and another one with no outcome is forbidden, so
 * the Turn it opens if it arrives later is refused cancelled.
 * A cancellation never touches a Turn with another message id.
 */
export function registerTurnCancelRoute(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; sessionTokenKey: Buffer; keyring: Keyring; runningTurns: RunningTurns }): void {
  const { pool, runningTurns } = dependencies;
  app.post(cancelRoute, requireSessionToken(http, dependencies), http.limitBody(cancelBodyBytes), async (context) => {
    const { scope } = context.get("admission");
    const request = await http.readBody(context, turnCancelRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    const conversationID = parseUUID(context.req.param("conversationID"));
    if (!conversationID) {
      return http.fail(context, 404, "conversationNotFound");
    }
    const key = runningKey(scope, conversationID);
    const found = await runningTurns.exclusive(key, async (): Promise<{ decided: Promise<TurnDecision> } | { state: TurnCancelResponse["state"] }> => {
      const note = runningTurns.note(key);
      if (note?.messageID === request.messageID) {
        note.cancel.abort();
        return { decided: note.decided };
      }
      const state = storedState(await entriesOf(pool, scope, conversationID), request.messageID);
      if (state === "notRunning" && runningTurns.wasUndone(key, request.messageID)) {
        return { state: "finished" };
      }
      if (state === "notRunning") {
        runningTurns.forbid(key, request.messageID);
      }
      return { state };
    });
    if ("state" in found) {
      return http.reply(context, 200, { state: found.state } satisfies TurnCancelResponse);
    }
    const decision = await found.decided;
    if (decision === "failed") {
      return http.fail(context, 500, "settlementFailed");
    }
    return http.reply(context, 200, { state: decision } satisfies TurnCancelResponse);
  });
}
