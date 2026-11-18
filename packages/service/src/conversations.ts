import { randomUUID } from "node:crypto";
import type pg from "pg";
import { inTransaction, insertedRow } from "./database.js";
import type { Queryable } from "./database.js";
import { openEntry, openTitle, sealEntry, sealTitle } from "./entryCodec.js";
import type { ConversationScope, EntryContent } from "./entryCodec.js";
import { StoredDataIntegrityError } from "./sealedBox.js";

export interface StoredEntry {
  sequence: number;
  turnID: string;
  createdAt: string;
  content: EntryContent;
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

export type Acceptance = { state: "accepted"; turnID: string; expiresAt: string; history: StoredEntry[] } | { state: "notFound" } | { state: "busy" };

export type Settlement = "stored" | "expired" | "deleted";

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

const inScope = "organization_id = $1 AND assistant_id = $2 AND end_user_hash = $3";
const conversationInScope = `${inScope} AND conversation_id = $4`;
const joinedInScope = "c.organization_id = $1 AND c.assistant_id = $2 AND c.end_user_hash = $3 AND c.conversation_id = $4";
const joinEntries = "e.conversation_id = c.conversation_id AND e.organization_id = c.organization_id";
const conversationColumns = "conversation_id, title, created_at, last_message_at, last_message_at::text AS position, turn_id, turn_expires_at";
const leaseActive = "coalesce(turn_expires_at > now(), false) AS lease_active";

type LeasedRow = ConversationRow & { lease_active: boolean };
const selectInScope = `SELECT ${conversationColumns}, ${leaseActive} FROM conversations WHERE ${conversationInScope}`;

function scopeParameters(scope: ConversationScope): (string | Buffer)[] {
  return [scope.organizationID, scope.assistantID, scope.endUserHash];
}

function titleOf(scope: ConversationScope, row: ConversationRow): string | null {
  const { state, title } = openTitle({ ...scope, conversationID: row.conversation_id }, row.title);
  if (state === "untitled") {
    return null;
  }
  return title;
}

async function entriesOf(db: Queryable, scope: ConversationScope, conversationID: string): Promise<StoredEntry[]> {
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

async function appendEntry(db: Queryable, scope: ConversationScope, conversationID: string, turnID: string, content: EntryContent): Promise<void> {
  const { next: sequence } = insertedRow(
    await db.query<{ next: number }>(
      `SELECT coalesce(max(e.sequence), 0)::int + 1 AS next
       FROM conversations c LEFT JOIN conversation_entries e ON ${joinEntries}
      WHERE ${joinedInScope}`,
      [...scopeParameters(scope), conversationID],
    ),
  );
  await db.query(
    `INSERT INTO conversation_entries (conversation_id, sequence, organization_id, content)
     SELECT conversation_id, $5, organization_id, $6 FROM conversations WHERE ${conversationInScope}`,
    [...scopeParameters(scope), conversationID, sequence, sealEntry({ ...scope, conversationID, sequence }, { turnID, content })],
  );
}

async function lockConversation(db: Queryable, scope: ConversationScope, conversationID: string): Promise<LeasedRow | undefined> {
  const { rows } = await db.query<LeasedRow>(`${selectInScope} FOR UPDATE`, [...scopeParameters(scope), conversationID]);
  return rows[0];
}

export async function createConversation(db: Queryable, scope: ConversationScope): Promise<{ conversationID: string; createdAt: string }> {
  const conversationID = randomUUID();
  const result = await db.query<{ conversation_id: string; created_at: Date }>(
    "INSERT INTO conversations (conversation_id, organization_id, assistant_id, end_user_hash, title) VALUES ($4, $1, $2, $3, $5) RETURNING conversation_id, created_at",
    [...scopeParameters(scope), conversationID, sealTitle({ ...scope, conversationID }, { state: "untitled", title: "" })],
  );
  const row = insertedRow(result);
  return { conversationID: row.conversation_id, createdAt: row.created_at.toISOString() };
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

/*
 * Opens a Turn: under a row lock, authenticates the Conversation's sealed
 * title, refuses a Conversation whose lease is still live, records a Turn
 * whose lease expired as turnExpired only when its own message is the last
 * entry (a lease without one was not written by a Turn), then takes the
 * lease, stamps the activity time, titles an untitled Conversation with the
 * provisional title given and appends the End User's message, all in one
 * transaction. The history returned is what came before this message.
 */
export async function acceptTurn(pool: pg.Pool, scope: ConversationScope, conversationID: string, turn: { text: string; provisionalTitle: string; leaseSeconds: number }): Promise<Acceptance> {
  const { text, provisionalTitle, leaseSeconds } = turn;
  return inTransaction(pool, async (client) => {
    const row = await lockConversation(client, scope, conversationID);
    if (!row) {
      return { state: "notFound" };
    }
    let title = row.title;
    if (openTitle({ ...scope, conversationID }, row.title).state === "untitled") {
      title = sealTitle({ ...scope, conversationID }, { state: "provisional", title: provisionalTitle });
    }
    if (row.lease_active) {
      return { state: "busy" };
    }
    if (row.turn_id) {
      const last = (await entriesOf(client, scope, conversationID)).at(-1);
      if (last?.turnID !== row.turn_id || last.content.kind !== "endUserMessage") {
        throw new StoredDataIntegrityError();
      }
      await appendEntry(client, scope, conversationID, row.turn_id, { kind: "turnFailed", reason: "turnExpired" });
    }
    const turnID = randomUUID();
    const leased = await client.query<{ turn_expires_at: Date }>(
      `UPDATE conversations
          SET turn_id = $5, turn_expires_at = now() + make_interval(secs => $6), last_message_at = now(), title = $7
        WHERE ${conversationInScope} RETURNING turn_expires_at`,
      [...scopeParameters(scope), conversationID, turnID, leaseSeconds, title],
    );
    const history = await entriesOf(client, scope, conversationID);
    await appendEntry(client, scope, conversationID, turnID, { kind: "endUserMessage", text });
    return { state: "accepted", turnID, expiresAt: insertedRow(leased).turn_expires_at.toISOString(), history };
  });
}

/*
 * Stores a Turn's outcome and releases its lease in one transaction. A Turn
 * whose expired lease another Turn took over was already recorded as expired
 * and stores nothing more, nor does a deleted Conversation.
 */
export async function settleTurn(pool: pg.Pool, scope: ConversationScope, conversationID: string, turnID: string, outcome: EntryContent): Promise<Settlement> {
  return inTransaction(pool, async (client) => {
    const row = await lockConversation(client, scope, conversationID);
    if (!row) {
      return "deleted";
    }
    if (row.turn_id !== turnID) {
      return "expired";
    }
    await appendEntry(client, scope, conversationID, turnID, outcome);
    await client.query(`UPDATE conversations SET turn_id = NULL, turn_expires_at = NULL, last_message_at = now() WHERE ${conversationInScope}`, [
      ...scopeParameters(scope),
      conversationID,
    ]);
    return "stored";
  });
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
