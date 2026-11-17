import { randomUUID } from "node:crypto";
import type pg from "pg";
import { inTransaction, insertedRow } from "./database.js";
import type { Queryable } from "./database.js";
import { decodeEntry, decodeTitle, encodeEntry, encodeTitle } from "./entryCodec.js";
import type { ConversationScope, EntryContent } from "./entryCodec.js";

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
  title: Buffer | null;
  created_at: Date;
  last_message_at: Date | null;
  position: string | null;
  turn_id: string | null;
  turn_expires_at: Date | null;
}

interface EntryRow {
  sequence: number;
  turn_id: string;
  kind: string;
  content: Buffer;
  created_at: Date;
}

const inScope = "organization_id = $1 AND assistant_id = $2 AND end_user_id = $3";
const conversationInScope = `${inScope} AND conversation_id = $4`;
const joinedInScope = "c.organization_id = $1 AND c.assistant_id = $2 AND c.end_user_id = $3 AND c.conversation_id = $4";
const joinEntries = "e.conversation_id = c.conversation_id AND e.organization_id = c.organization_id";
const conversationColumns = "conversation_id, title, created_at, last_message_at, last_message_at::text AS position, turn_id, turn_expires_at";
const leaseActive = "coalesce(turn_expires_at > now(), false) AS lease_active";

type LeasedRow = ConversationRow & { lease_active: boolean };
const selectInScope = `SELECT ${conversationColumns}, ${leaseActive} FROM conversations WHERE ${conversationInScope}`;

function scopeParameters(scope: ConversationScope): string[] {
  return [scope.organizationID, scope.assistantID, scope.endUserID];
}

function titleOf(scope: ConversationScope, row: ConversationRow): string | null {
  if (!row.title) {
    return null;
  }
  return decodeTitle({ ...scope, conversationID: row.conversation_id }, row.title);
}

async function entriesOf(db: Queryable, scope: ConversationScope, conversationID: string): Promise<StoredEntry[]> {
  const { rows } = await db.query<EntryRow>(
    `SELECT e.sequence, e.turn_id, e.kind, e.content, e.created_at
       FROM conversation_entries e JOIN conversations c ON ${joinEntries}
      WHERE ${joinedInScope}
      ORDER BY e.sequence`,
    [...scopeParameters(scope), conversationID],
  );
  return rows.map((row) => ({
    sequence: row.sequence,
    turnID: row.turn_id,
    createdAt: row.created_at.toISOString(),
    content: decodeEntry({ ...scope, conversationID, sequence: row.sequence }, row.kind, row.content),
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
  const encoded = encodeEntry({ ...scope, conversationID, sequence }, content);
  await db.query(
    `INSERT INTO conversation_entries (conversation_id, sequence, organization_id, turn_id, kind, content)
     SELECT conversation_id, $5, organization_id, $6, $7, $8 FROM conversations WHERE ${conversationInScope}`,
    [...scopeParameters(scope), conversationID, sequence, turnID, encoded.kind, encoded.content],
  );
}

async function lockConversation(db: Queryable, scope: ConversationScope, conversationID: string): Promise<LeasedRow | undefined> {
  const { rows } = await db.query<LeasedRow>(`${selectInScope} FOR UPDATE`, [...scopeParameters(scope), conversationID]);
  return rows[0];
}

export async function createConversation(db: Queryable, scope: ConversationScope): Promise<{ conversationID: string; createdAt: string }> {
  const result = await db.query<{ conversation_id: string; created_at: Date }>(
    "INSERT INTO conversations (conversation_id, organization_id, assistant_id, end_user_id) VALUES ($4, $1, $2, $3) RETURNING conversation_id, created_at",
    [...scopeParameters(scope), randomUUID()],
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
 * Opens a Turn: under a row lock, refuses a Conversation whose lease is still
 * live, records a Turn whose lease expired as turnExpired, then takes the
 * lease, stamps the activity time, keeps the provisional title given for a
 * first message and appends the End User's message, all in one transaction.
 * The history returned is what came before this message.
 */
export async function acceptTurn(pool: pg.Pool, scope: ConversationScope, conversationID: string, turn: { text: string; provisionalTitle: string; leaseSeconds: number }): Promise<Acceptance> {
  const { text, provisionalTitle, leaseSeconds } = turn;
  return inTransaction(pool, async (client) => {
    const row = await lockConversation(client, scope, conversationID);
    if (!row) {
      return { state: "notFound" };
    }
    if (row.lease_active) {
      return { state: "busy" };
    }
    if (row.turn_id) {
      await appendEntry(client, scope, conversationID, row.turn_id, { kind: "turnFailed", reason: "turnExpired" });
    }
    const turnID = randomUUID();
    const provisional = encodeTitle({ ...scope, conversationID }, provisionalTitle);
    const leased = await client.query<{ turn_expires_at: Date }>(
      `UPDATE conversations
          SET turn_id = $5, turn_expires_at = now() + make_interval(secs => $6), last_message_at = now(),
              title = coalesce(title, $7), title_state = coalesce(title_state, 'provisional')
        WHERE ${conversationInScope} RETURNING turn_expires_at`,
      [...scopeParameters(scope), conversationID, turnID, leaseSeconds, provisional],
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

export async function setGeneratedTitle(db: Queryable, scope: ConversationScope, conversationID: string, title: string): Promise<void> {
  await db.query(`UPDATE conversations SET title = $5, title_state = 'generated' WHERE ${conversationInScope} AND title_state = 'provisional'`, [
    ...scopeParameters(scope),
    conversationID,
    encodeTitle({ ...scope, conversationID }, title),
  ]);
}
