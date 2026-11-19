import { randomUUID } from "node:crypto";
import type { ToolResult } from "@wisp-embed/protocol/turn";
import type pg from "pg";
import { appendContextualUpdates, appendEntry, entriesOf, latestContextualUpdates, lockConversation, releaseLease, setHistoryStart, takeLease } from "./conversations.js";
import type { StoredContextualUpdate, StoredEntry } from "./conversations.js";
import { inTransaction } from "./database.js";
import { openHistoryStart, openTitle, sealHistoryStart, sealTitle } from "./entryCodec.js";
import type { ConversationScope, EntryContent } from "./entryCodec.js";
import { StoredDataIntegrityError } from "./sealedBox.js";

export type TurnInput = ({ kind: "message"; text: string; provisionalTitle: string } | { kind: "results"; roundTurnID: string; results: ToolResult[] }) & { contextualUpdates: string[] };

export interface ConversationSnapshot {
  turnID: string;
  entries: StoredEntry[];
  contextualUpdates: StoredContextualUpdate[];
  historyStart: number;
}

type Refusal = "toolResultsRequired" | "toolResultsMismatch";

export type Acceptance = ({ state: "accepted"; expiresAt: string } & ConversationSnapshot) | { state: "notFound" | "busy" | Refusal };

export type Settlement = "stored" | "expired" | "deleted";

const openingKinds: readonly string[] = ["endUserMessage", "toolResults"];

/*
 * Decides what opens a Turn, from the authenticated entries alone and before
 * anything is written. A message is refused while the last entry is a round
 * of calls. Results must name that round and answer each of its calls exactly
 * once; they are put in call order.
 */
function openingOf(input: TurnInput, entries: StoredEntry[]): EntryContent | Refusal {
  const last = entries.at(-1);
  if (input.kind === "message" && last?.content.kind === "toolCalls") {
    return "toolResultsRequired";
  }
  if (input.kind === "message") {
    return { kind: "endUserMessage", text: input.text };
  }
  if (last?.content.kind !== "toolCalls" || last.turnID !== input.roundTurnID) {
    return "toolResultsMismatch";
  }
  const byID = new Map(input.results.map((result) => [result.callID, result]));
  const ordered = last.content.calls.map((call) => byID.get(call.callID)).filter((result) => result !== undefined);
  if (byID.size !== input.results.length || ordered.length !== input.results.length || ordered.length !== last.content.calls.length) {
    return "toolResultsMismatch";
  }
  return { kind: "toolResults", results: ordered };
}

/*
 * Opens a Turn in one transaction, under a row lock: authenticates the
 * Conversation's sealed title and its entries, refuses a Conversation whose
 * lease is still live, decides what opens the Turn (refusals write nothing),
 * records a Turn whose lease expired as turnExpired only when its own opening
 * entry is the last one (a lease without one was not written by a Turn), then
 * takes the lease, stamps the activity time, titles an untitled Conversation
 * with a message's provisional title, appends the opening entry and stores
 * the Contextual Updates sent with it. It answers with the snapshot the
 * model request is built from: the entries, ending with the opening one, the
 * latest Contextual Updates and the stored history start.
 */
export async function acceptTurn(pool: pg.Pool, scope: ConversationScope, conversationID: string, input: TurnInput, leaseSeconds: number): Promise<Acceptance> {
  const titleContext = { ...scope, conversationID };
  return inTransaction(pool, async (client) => {
    const locked = await lockConversation(client, scope, conversationID);
    if (!locked) {
      return { state: "notFound" };
    }
    let title = locked.title;
    if (openTitle(titleContext, locked.title).state === "untitled" && input.kind === "message") {
      title = sealTitle(titleContext, { state: "provisional", title: input.provisionalTitle });
    }
    if (locked.leaseActive) {
      return { state: "busy" };
    }
    const entries = await entriesOf(client, scope, conversationID);
    const last = entries.at(-1);
    if (locked.leaseTurnID && (last?.turnID !== locked.leaseTurnID || !openingKinds.includes(last.content.kind))) {
      throw new StoredDataIntegrityError();
    }
    const opening = openingOf(input, entries);
    if (typeof opening === "string") {
      return { state: opening };
    }
    if (locked.leaseTurnID) {
      entries.push(await appendEntry(client, scope, conversationID, locked.leaseTurnID, { kind: "turnFailed", reason: "turnExpired" }));
    }
    const turnID = randomUUID();
    const expiresAt = await takeLease(client, scope, conversationID, { turnID, seconds: leaseSeconds, title });
    entries.push(await appendEntry(client, scope, conversationID, turnID, opening));
    await appendContextualUpdates(client, scope, conversationID, input.contextualUpdates);
    let historyStart = 0;
    if (locked.historyStart) {
      historyStart = openHistoryStart(titleContext, locked.historyStart);
    }
    return { state: "accepted", turnID, expiresAt, entries, contextualUpdates: await latestContextualUpdates(client, scope, conversationID), historyStart };
  });
}

/*
 * Stores a Turn's outcome, the history start it moved to if any, and releases
 * its lease in one transaction. A Turn whose expired lease another Turn took
 * over was already recorded as expired and stores nothing more, nor does a
 * deleted Conversation.
 */
export async function settleTurn(pool: pg.Pool, scope: ConversationScope, conversationID: string, turnID: string, outcome: EntryContent, movedStart?: number): Promise<Settlement> {
  return inTransaction(pool, async (client) => {
    const locked = await lockConversation(client, scope, conversationID);
    if (!locked) {
      return "deleted";
    }
    if (locked.leaseTurnID !== turnID) {
      return "expired";
    }
    await appendEntry(client, scope, conversationID, turnID, outcome);
    if (movedStart !== undefined) {
      await setHistoryStart(client, scope, conversationID, sealHistoryStart({ ...scope, conversationID }, movedStart));
    }
    await releaseLease(client, scope, conversationID);
    return "stored";
  });
}
