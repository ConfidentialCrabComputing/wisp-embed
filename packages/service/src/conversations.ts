import { randomUUID } from "node:crypto";
import { maxContextualUpdatesPerRequest } from "@wisp-embed/protocol/contextualUpdate";
import type pg from "pg";
import { inTransaction, insertedRow } from "./database.js";
import type { Queryable } from "./database.js";
import { openContextualUpdate, openEntry, openTitle, sealContextualUpdate, sealEntry, sealTitle } from "./entryCodec.js";
import type { ConversationScope, EntryContent } from "./entryCodec.js";

export interface StoredEntry {
  sequence: number;
  turnID: string;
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
  openTurn: { turnID: string; expiresAt: string } | null;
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
  turn_id: string | null;
  turn_expires_at: Date | null;
}

interface EntryRow {
  sequence: number;
  content: Buffer;
  created_at: Date;
}

export const inScope = "organization_id = $1 AND assistant_id = $2 AND end_user_hash = $3";
export const conversationInScope = `${inScope} AND conversation_id = $4`;
export const joinedInScope = "c.organization_id = $1 AND c.assistant_id = $2 AND c.end_user_hash = $3 AND c.conversation_id = $4";
export const joinEntries = "e.conversation_id = c.conversation_id AND e.organization_id = c.organization_id";
const joinUpdates = "u.conversation_id = c.conversation_id AND u.organization_id = c.organization_id";
const conversationColumns = "conversation_id, title, created_at, last_message_at, last_message_at::text AS position, turn_id, turn_expires_at";
const leaseActive = "coalesce(turn_expires_at > now(), false) AS lease_active";

type LeasedRow = ConversationRow & { lease_active: boolean; history_start: Buffer | null };
const selectInScope = `SELECT ${conversationColumns}, ${leaseActive}, history_start FROM conversations WHERE ${conversationInScope}`;

export function scopeParameters(scope: ConversationScope): (string | Buffer)[] {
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

export async function appendEntry(db: Queryable, scope: ConversationScope, conversationID: string, turnID: string, content: EntryContent): Promise<StoredEntry> {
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
      `INSERT INTO conversation_entries (conversation_id, sequence, organization_id, content)
       SELECT conversation_id, $5, organization_id, $6 FROM conversations WHERE ${conversationInScope} RETURNING created_at`,
      [...scopeParameters(scope), conversationID, sequence, sealEntry({ ...scope, conversationID, sequence }, { turnID, content })],
    ),
  );
  return { sequence, turnID, createdAt: inserted.created_at.toISOString(), content };
}

interface LockedConversation {
  title: Buffer;
  leaseTurnID: string | null;
  leaseActive: boolean;
  historyStart: Buffer | null;
}

export async function lockConversation(db: Queryable, scope: ConversationScope, conversationID: string): Promise<LockedConversation | undefined> {
  const { rows } = await db.query<LeasedRow>(`${selectInScope} FOR UPDATE`, [...scopeParameters(scope), conversationID]);
  const [row] = rows;
  if (!row) {
    return undefined;
  }
  return { title: row.title, leaseTurnID: row.turn_id, leaseActive: row.lease_active, historyStart: row.history_start };
}

export async function setHistoryStart(db: Queryable, scope: ConversationScope, conversationID: string, sealed: Buffer): Promise<void> {
  await db.query(`UPDATE conversations SET history_start = $5 WHERE ${conversationInScope}`, [...scopeParameters(scope), conversationID, sealed]);
}

export async function appendContextualUpdates(db: Queryable, scope: ConversationScope, conversationID: string, texts: string[]): Promise<void> {
  if (texts.length === 0) {
    return;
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
        `INSERT INTO contextual_updates (conversation_id, sequence, organization_id, content)
         SELECT conversation_id, $5, organization_id, $6 FROM conversations WHERE ${conversationInScope} RETURNING sequence`,
        [...scopeParameters(scope), conversationID, sequence, sealContextualUpdate({ ...scope, conversationID, sequence }, text)],
      ),
    );
  }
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

export async function createConversation(pool: pg.Pool, scope: ConversationScope, contextualUpdates: string[]): Promise<{ conversationID: string; createdAt: string }> {
  const conversationID = randomUUID();
  return inTransaction(pool, async (client) => {
    const result = await client.query<{ conversation_id: string; created_at: Date }>(
      "INSERT INTO conversations (conversation_id, organization_id, assistant_id, end_user_hash, title) VALUES ($4, $1, $2, $3, $5) RETURNING conversation_id, created_at",
      [...scopeParameters(scope), conversationID, sealTitle({ ...scope, conversationID }, { state: "untitled", title: "" })],
    );
    const row = insertedRow(result);
    await appendContextualUpdates(client, scope, conversationID, contextualUpdates);
    return { conversationID: row.conversation_id, createdAt: row.created_at.toISOString() };
  });
}

/*
 * Stores Contextual Updates on one of the End User's Conversations, under
 * its row lock so their sequence follows the order they were stored in.
 * Answers false when the Conversation is not theirs or no longer exists.
 */
export async function storeContextualUpdates(pool: pg.Pool, scope: ConversationScope, conversationID: string, texts: string[]): Promise<boolean> {
  return inTransaction(pool, async (client) => {
    if (!(await lockConversation(client, scope, conversationID))) {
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
 * Reads a Conversation and its entries from one snapshot, so a Turn is never
 * shown open beside its own terminal entry.
 */
export async function readConversation(pool: pg.Pool, scope: ConversationScope, conversationID: string): Promise<ConversationRecord | undefined> {
  return inTransaction(pool, async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    const { rows } = await client.query<LeasedRow>(selectInScope, [...scopeParameters(scope), conversationID]);
    const [row] = rows;
    if (!row) {
      return undefined;
    }
    let openTurn: ConversationRecord["openTurn"] = null;
    if (row.turn_id && row.turn_expires_at && row.lease_active) {
      openTurn = { turnID: row.turn_id, expiresAt: row.turn_expires_at.toISOString() };
    }
    return {
      conversationID: row.conversation_id,
      title: titleOf(scope, row),
      createdAt: row.created_at.toISOString(),
      lastMessageAt: row.last_message_at?.toISOString() ?? null,
      openTurn,
      entries: await entriesOf(client, scope, conversationID),
    };
  });
}

export async function deleteConversation(db: Queryable, scope: ConversationScope, conversationID: string): Promise<boolean> {
  const { rowCount } = await db.query(`DELETE FROM conversations WHERE ${conversationInScope}`, [...scopeParameters(scope), conversationID]);
  return rowCount === 1;
}

export async function takeLease(db: Queryable, scope: ConversationScope, conversationID: string, lease: { turnID: string; seconds: number; title: Buffer }): Promise<string> {
  const leased = await db.query<{ turn_expires_at: Date }>(
    `UPDATE conversations
        SET turn_id = $5, turn_expires_at = now() + make_interval(secs => $6), last_message_at = now(), title = $7
      WHERE ${conversationInScope} RETURNING turn_expires_at`,
    [...scopeParameters(scope), conversationID, lease.turnID, lease.seconds, lease.title],
  );
  return insertedRow(leased).turn_expires_at.toISOString();
}

export async function stampLastMessage(db: Queryable, scope: ConversationScope, conversationID: string): Promise<void> {
  await db.query(`UPDATE conversations SET last_message_at = now() WHERE ${conversationInScope}`, [...scopeParameters(scope), conversationID]);
}

export async function releaseLease(db: Queryable, scope: ConversationScope, conversationID: string): Promise<void> {
  await db.query(`UPDATE conversations SET turn_id = NULL, turn_expires_at = NULL, last_message_at = now() WHERE ${conversationInScope}`, [...scopeParameters(scope), conversationID]);
}

export async function setGeneratedTitle(pool: pg.Pool, scope: ConversationScope, conversationID: string, title: string): Promise<void> {
  const context = { ...scope, conversationID };
  await inTransaction(pool, async (client) => {
    const { rows } = await client.query<{ title: Buffer }>(`SELECT title FROM conversations WHERE ${conversationInScope} FOR UPDATE`, [...scopeParameters(scope), conversationID]);
    const sealed = rows[0]?.title;
    if (!sealed || openTitle(context, sealed).state !== "provisional") {
      return;
    }
    await client.query(`UPDATE conversations SET title = $5 WHERE ${conversationInScope}`, [...scopeParameters(scope), conversationID, sealTitle(context, { state: "generated", title })]);
  });
}
