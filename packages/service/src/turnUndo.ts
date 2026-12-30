import type pg from "pg";
import { entriesOf, lockConversation } from "./conversations.js";
import type { StoredConversation } from "./conversations.js";
import { insertedRow, inTransaction } from "./database.js";
import { lockEndUserDocuments } from "./documentStore.js";
import type { ConversationScope } from "./entryCodec.js";
import { releaseHold, utcBounds } from "./usageLedger.js";

export interface Opening {
  turnID: string;
  kind: "message" | "results";
  sequence: number;
  inserted: boolean;
  title: { before: Buffer; stamped: Buffer };
  lastMessageAt: { before: string | null; stamped: string };
  updates: { first: number; count: number };
}

export type Undone = { kind: "limit"; retryAt: string } | { kind: "deleted" };

const holdsNothingElse = `NOT EXISTS (SELECT 1 FROM conversation_entries e WHERE e.conversation_key = $1)
  AND NOT EXISTS (SELECT 1 FROM conversation_documents d WHERE d.conversation_key = $1)
  AND NOT EXISTS (SELECT 1 FROM contextual_updates u WHERE u.conversation_key = $1)`;

async function anyCommitted(client: pg.PoolClient, transactionIDs: string[]): Promise<boolean> {
  if (transactionIDs.length === 0) {
    return false;
  }
  const row = await client.query<{ committed: boolean }>("SELECT coalesce(bool_or(pg_xact_status(earlier::xid8) = 'committed'), false) AS committed FROM unnest($1::text[]) earlier", [transactionIDs]);
  return insertedRow(row).committed;
}

/*
 * Takes back, in one transaction under the Conversation's row lock, what
 * admitting a message Turn stored, so the Turn ends as a limit that stored
 * nothing: its hold, the documents it sent (ready again), its entry and its
 * images, its Contextual Updates, then its title and last message time where
 * nothing changed them since. A Conversation it inserted is deleted when it
 * holds nothing else, or else left as a document upload leaves one: absent
 * until a message is stored. A results Turn keeps its results, as at a
 * limit. Undoing again, or a Turn whose entry is gone, changes nothing more.
 * Returns when to retry, by the database clock the ledger uses: resetsAt
 * when it is in the future, else the start of the next UTC month; or
 * deleted when the Conversation is gone and only a deletion can have
 * removed it: the Turn did not insert it, or no earlier attempt of this undo
 * that deleted it committed. An attempt that deletes the Conversation adds
 * its transaction ID to deletions before it commits, so a retry after a lost
 * reply asks the database whether that attempt committed. The lookup of a
 * deleted row waits for the transaction that deleted it to end, so that
 * answer is final.
 */
export async function undoTurn(pool: Pick<pg.Pool, "connect">, scope: ConversationScope, conversation: StoredConversation, opening: Opening, resetsAt: string | undefined, deletions: string[]): Promise<Undone> {
  return inTransaction(pool, async (client): Promise<Undone> => {
    const retryRow = await client.query<{ retry: Date }>(`SELECT CASE WHEN $1::timestamptz > now() THEN $1::timestamptz ELSE b.month_end END AS retry FROM (${utcBounds}) b`, [resetsAt ?? null]);
    const limit: Undone = { kind: "limit", retryAt: insertedRow(retryRow).retry.toISOString() };
    if (opening.kind === "message") {
      await lockEndUserDocuments(client, scope);
    }
    await releaseHold(client, opening.turnID);
    const locked = await lockConversation(client, scope, conversation.conversationID);
    if (locked?.conversationKey !== conversation.conversationKey && (!opening.inserted || !(await anyCommitted(client, deletions)))) {
      return { kind: "deleted" };
    }
    if (opening.kind === "results" || locked?.conversationKey !== conversation.conversationKey) {
      return limit;
    }
    const entry = (await entriesOf(client, scope, conversation.conversationID)).find((stored) => stored.sequence === opening.sequence);
    if (entry?.turnID !== opening.turnID) {
      return limit;
    }
    const key = conversation.conversationKey;
    await client.query("UPDATE conversation_documents SET state = 'ready', sequence = NULL, position = NULL WHERE conversation_key = $1 AND sequence = $2", [key, opening.sequence]);
    await client.query("DELETE FROM conversation_entries WHERE conversation_key = $1 AND sequence = $2", [key, opening.sequence]);
    await client.query("DELETE FROM contextual_updates WHERE conversation_key = $1 AND sequence >= $2 AND sequence < $3", [key, opening.updates.first, opening.updates.first + opening.updates.count]);
    if (opening.inserted) {
      const deleted = await client.query<{ xid: string }>(`DELETE FROM conversations WHERE conversation_key = $1 AND ${holdsNothingElse} RETURNING pg_current_xact_id()::text AS xid`, [key]);
      const [deletion] = deleted.rows;
      if (deletion) {
        deletions.push(deletion.xid);
        return limit;
      }
      await client.query("UPDATE conversations SET opened_by_upload = true WHERE conversation_key = $1", [key]);
    }
    await client.query(
      `UPDATE conversations SET title = CASE WHEN title = $2 THEN $3 ELSE title END,
              last_message_at = CASE WHEN last_message_at = $4::timestamptz THEN $5::timestamptz ELSE last_message_at END
        WHERE conversation_key = $1`,
      [key, opening.title.stamped, opening.title.before, opening.lastMessageAt.stamped, opening.lastMessageAt.before],
    );
    return limit;
  });
}
