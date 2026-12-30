import { maxContextualUpdatesPerRequest } from "@usewisp/embed-protocol/contextualUpdate";
import type pg from "pg";
import { inTransaction, insertedRow } from "./database.js";
import type { Queryable } from "./database.js";
import { openContextualUpdate, openEntry, openTitle, sealContextualUpdate, sealEntry, sealTitle } from "./entryCodec.js";
import type { ConversationScope, EntryContent } from "./entryCodec.js";

export interface StoredEntry {
  sequence: number;
  turnID: string;
  messageID?: string;
  createdAt: string;
  content: EntryContent;
}

export interface StoredContextualUpdate {
  createdAt: string;
  text: string;
}

export interface ConversationSummary {
  conversationID: string;
  title: string | null;
  createdAt: string;
  lastMessageAt: string;
}

export interface ConversationRecord {
  conversationID: string;
  title: string | null;
  createdAt: string;
  lastMessageAt: string | null;
  entries: StoredEntry[];
}

export interface ListPosition {
  lastMessageAt: string;
  conversationID: string;
}

export interface ConversationListing {
  conversations: ConversationSummary[];
  next?: ListPosition;
}

interface ConversationRow {
  conversation_id: string;
  title: Buffer;
  created_at: Date;
  last_message_at: Date | null;
  position: string | null;
}

interface EntryRow {
  sequence: number;
  content: Buffer;
  created_at: Date;
}

export const endUserInScope = "organization_id = $1 AND assistant_id = $2 AND end_user_hash = $3";
export const inScope = "organization_id = $1 AND assistant_id = $2 AND holder_hash = $3";
export const conversationInScope = `${inScope} AND conversation_id = $4`;
export const joinedInScope = "c.organization_id = $1 AND c.assistant_id = $2 AND c.holder_hash = $3 AND c.conversation_id = $4";
export const joinEntries = "e.conversation_key = c.conversation_key";
const joinUpdates = "u.conversation_key = c.conversation_key";
const conversationColumns = "conversation_id, title, created_at, last_message_at, last_message_at::text AS position";

type KeyedRow = ConversationRow & { history_start: Buffer | null; conversation_key: string; opened_by_upload: boolean };
const selectInScope = `SELECT ${conversationColumns}, history_start, conversation_key, opened_by_upload FROM conversations WHERE ${conversationInScope}`;

export function scopeParameters(scope: ConversationScope): (string | Buffer)[] {
  return [scope.organizationID, scope.assistantID, scope.holderHash];
}

export function endUserParameters(scope: ConversationScope): (string | Buffer)[] {
  return [scope.organizationID, scope.assistantID, scope.endUserHash];
}

function titleOf(scope: ConversationScope, row: ConversationRow): string | null {
  const { state, title } = openTitle({ ...scope, conversationID: row.conversation_id }, row.title);
  if (state === "untitled") {
    return null;
  }
  return title;
}

export async function entriesOf(db: Queryable, scope: ConversationScope, conversationID: string): Promise<StoredEntry[]> {
  const { rows } = await db.query<EntryRow>(
    `SELECT e.sequence, e.content, e.created_at
       FROM conversation_entries e JOIN conversations c ON ${joinEntries}
      WHERE ${joinedInScope}
      ORDER BY e.sequence`,
    [...scopeParameters(scope), conversationID],
  );
  return rows.map((row) => ({
    sequence: row.sequence,
    createdAt: row.created_at.toISOString(),
    ...openEntry({ ...scope, conversationID, sequence: row.sequence }, row.content),
  }));
}

export interface EntryTurn {
  turnID: string;
  messageID: string;
}

export async function appendEntry(db: Queryable, scope: ConversationScope, conversationID: string, turn: EntryTurn, content: EntryContent): Promise<StoredEntry> {
  const { next: sequence } = insertedRow(
    await db.query<{ next: number }>(
      `SELECT coalesce(max(e.sequence), 0)::int + 1 AS next
       FROM conversations c LEFT JOIN conversation_entries e ON ${joinEntries}
      WHERE ${joinedInScope}`,
      [...scopeParameters(scope), conversationID],
    ),
  );
  const inserted = insertedRow(
    await db.query<{ created_at: Date }>(
      `INSERT INTO conversation_entries (conversation_key, sequence, organization_id, content)
       SELECT conversation_key, $5, organization_id, $6 FROM conversations WHERE ${conversationInScope} RETURNING created_at`,
      [...scopeParameters(scope), conversationID, sequence, sealEntry({ ...scope, conversationID, sequence }, { turnID: turn.turnID, messageID: turn.messageID, content })],
    ),
  );
  return { sequence, ...turn, createdAt: inserted.created_at.toISOString(), content };
}

export interface StoredConversation {
  conversationID: string;
  conversationKey: string;
}

export interface LockedConversation {
  conversationKey: string;
  title: Buffer;
  historyStart: Buffer | null;
  awaitsFirstMessage: boolean;
  lastMessageAt: string | null;
}

const awaitsFirstMessageCondition = "opened_by_upload AND last_message_at IS NULL";

function awaitsFirstMessageOf(row: KeyedRow): boolean {
  return row.opened_by_upload && row.last_message_at === null;
}

export async function lockConversation(db: Queryable, scope: ConversationScope, conversationID: string): Promise<LockedConversation | undefined> {
  const { rows } = await db.query<KeyedRow>(`${selectInScope} FOR UPDATE`, [...scopeParameters(scope), conversationID]);
  const [row] = rows;
  if (!row) {
    return undefined;
  }
  return { conversationKey: row.conversation_key, title: row.title, historyStart: row.history_start, awaitsFirstMessage: awaitsFirstMessageOf(row), lastMessageAt: row.position };
}

export async function setHistoryStart(db: Queryable, scope: ConversationScope, conversationID: string, sealed: Buffer): Promise<void> {
  await db.query(`UPDATE conversations SET history_start = $5 WHERE ${conversationInScope}`, [...scopeParameters(scope), conversationID, sealed]);
}

/*
 * Appends Contextual Updates after the Conversation's latest one, then
 * deletes all but the latest maxContextualUpdatesPerRequest, the only ones a
 * Turn reads, so the updates of one Conversation never grow past that count.
 * Answers the sequence of the first appended update, 0 when none is.
 */
export async function appendContextualUpdates(db: Queryable, scope: ConversationScope, conversationID: string, texts: string[]): Promise<number> {
  if (texts.length === 0) {
    return 0;
  }
  const { next } = insertedRow(
    await db.query<{ next: number }>(
      `SELECT coalesce(max(u.sequence), 0)::int + 1 AS next
       FROM conversations c LEFT JOIN contextual_updates u ON ${joinUpdates}
      WHERE ${joinedInScope}`,
      [...scopeParameters(scope), conversationID],
    ),
  );
  for (const [index, text] of texts.entries()) {
    const sequence = next + index;
    insertedRow(
      await db.query(
        `INSERT INTO contextual_updates (conversation_key, sequence, organization_id, content)
         SELECT conversation_key, $5, organization_id, $6 FROM conversations WHERE ${conversationInScope} RETURNING sequence`,
        [...scopeParameters(scope), conversationID, sequence, sealContextualUpdate({ ...scope, conversationID, sequence }, text)],
      ),
    );
  }
  await db.query(
    `DELETE FROM contextual_updates u USING conversations c
      WHERE ${joinUpdates} AND ${joinedInScope} AND u.sequence < $5`,
    [...scopeParameters(scope), conversationID, next + texts.length - maxContextualUpdatesPerRequest],
  );
  return next;
}

export async function latestContextualUpdates(db: Queryable, scope: ConversationScope, conversationID: string): Promise<StoredContextualUpdate[]> {
  const { rows } = await db.query<EntryRow>(
    `SELECT u.sequence, u.content, u.created_at
       FROM contextual_updates u JOIN conversations c ON ${joinUpdates}
      WHERE ${joinedInScope}
      ORDER BY u.sequence DESC LIMIT $5`,
    [...scopeParameters(scope), conversationID, maxContextualUpdatesPerRequest],
  );
  return rows.reverse().map((row) => ({ createdAt: row.created_at.toISOString(), text: openContextualUpdate({ ...scope, conversationID, sequence: row.sequence }, row.content) }));
}

export async function insertConversation(db: Queryable, scope: ConversationScope, conversationID: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `INSERT INTO conversations (conversation_id, organization_id, assistant_id, end_user_hash, browser_key_digest, title) VALUES ($4, $1, $2, $3, $5, $6)
     ON CONFLICT (organization_id, assistant_id, end_user_hash, conversation_id) DO NOTHING`,
    [...endUserParameters(scope), conversationID, scope.browserKeyDigest, sealTitle({ ...scope, conversationID }, { state: "untitled", title: "" })],
  );
  return rowCount === 1;
}

/*
 * Stores Contextual Updates on one of the End User's Conversations, under
 * its row lock so their sequence follows the order they were stored in.
 * Answers false when the Conversation is not theirs, no longer exists, or
 * was opened by a document upload and holds no message yet.
 */
export async function storeContextualUpdates(pool: pg.Pool, scope: ConversationScope, conversationID: string, texts: string[]): Promise<boolean> {
  return inTransaction(pool, async (client) => {
    const locked = await lockConversation(client, scope, conversationID);
    if (!locked || locked.awaitsFirstMessage) {
      return false;
    }
    await appendContextualUpdates(client, scope, conversationID, texts);
    return true;
  });
}

export async function listConversations(db: Queryable, scope: ConversationScope, after: ListPosition | undefined, limit: number): Promise<ConversationListing> {
  const { rows } = await db.query<ConversationRow & { last_message_at: Date; position: string }>(
    `SELECT ${conversationColumns} FROM conversations
      WHERE ${inScope} AND last_message_at IS NOT NULL
        AND ($4::timestamptz IS NULL OR (last_message_at, conversation_id) < ($4::timestamptz, $5::uuid))
      ORDER BY last_message_at DESC, conversation_id DESC LIMIT $6`,
    [...scopeParameters(scope), after?.lastMessageAt ?? null, after?.conversationID ?? null, limit + 1],
  );
  const page = rows.slice(0, limit);
  const conversations = page.map((row) => ({
    conversationID: row.conversation_id,
    title: titleOf(scope, row),
    createdAt: row.created_at.toISOString(),
    lastMessageAt: row.last_message_at.toISOString(),
  }));
  const last = page.at(-1);
  if (rows.length <= limit || !last) {
    return { conversations };
  }
  return { conversations, next: { lastMessageAt: last.position, conversationID: last.conversation_id } };
}

/*
 * Reads a Conversation and its entries from one snapshot, so what a Turn
 * stored is never seen half written. A Conversation a document upload opened
 * reads as absent until a message is stored in it, so the SDK still lets its
 * first Turn create it.
 */
export async function readConversation(pool: pg.Pool, scope: ConversationScope, conversationID: string): Promise<ConversationRecord | undefined> {
  return inTransaction(pool, async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    const { rows } = await client.query<KeyedRow>(selectInScope, [...scopeParameters(scope), conversationID]);
    const [row] = rows;
    if (!row || awaitsFirstMessageOf(row)) {
      return undefined;
    }
    return {
      conversationID: row.conversation_id,
      title: titleOf(scope, row),
      createdAt: row.created_at.toISOString(),
      lastMessageAt: row.last_message_at?.toISOString() ?? null,
      entries: await entriesOf(client, scope, conversationID),
    };
  });
}

export async function conversationExists(db: Queryable, scope: ConversationScope, conversationID: string): Promise<boolean> {
  return ((await db.query(`SELECT 1 FROM conversations WHERE ${conversationInScope} AND NOT (${awaitsFirstMessageCondition})`, [...scopeParameters(scope), conversationID])).rowCount ?? 0) > 0;
}

export async function deleteConversation(db: Queryable, scope: ConversationScope, conversationID: string): Promise<boolean> {
  const { rowCount } = await db.query(`DELETE FROM conversations WHERE ${conversationInScope}`, [...scopeParameters(scope), conversationID]);
  return rowCount === 1;
}

export async function stampAccepted(db: Queryable, scope: ConversationScope, conversationID: string, title: Buffer): Promise<string> {
  const stamped = await db.query<{ stamped: string }>(`UPDATE conversations SET last_message_at = now(), title = $5 WHERE ${conversationInScope} RETURNING last_message_at::text AS stamped`, [
    ...scopeParameters(scope),
    conversationID,
    title,
  ]);
  return insertedRow(stamped).stamped;
}

export async function stampLastMessage(db: Queryable, scope: ConversationScope, conversationID: string): Promise<void> {
  await db.query(`UPDATE conversations SET last_message_at = now() WHERE ${conversationInScope}`, [...scopeParameters(scope), conversationID]);
}

export async function setGeneratedTitle(pool: pg.Pool, scope: ConversationScope, conversation: StoredConversation, title: string): Promise<void> {
  const { conversationID } = conversation;
  const context = { ...scope, conversationID };
  await inTransaction(pool, async (client) => {
    const { rows } = await client.query<{ title: Buffer }>(`SELECT title FROM conversations WHERE ${conversationInScope} AND conversation_key = $5 FOR UPDATE`, [...scopeParameters(scope), conversationID, conversation.conversationKey]);
    const sealed = rows[0]?.title;
    if (!sealed || openTitle(context, sealed).state !== "provisional") {
      return;
    }
    await client.query(`UPDATE conversations SET title = $5 WHERE ${conversationInScope}`, [...scopeParameters(scope), conversationID, sealTitle(context, { state: "generated", title })]);
  });
}
