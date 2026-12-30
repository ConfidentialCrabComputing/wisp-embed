import type { DocumentDescription } from "@usewisp/embed-protocol/document";
import { isDeepStrictEqual } from "node:util";
import type pg from "pg";
import { z } from "zod";
import { minimumRetentionMinutes } from "./assistantDocument.js";
import {
  insertConversation,
  joinedInScope,
  lockConversation,
  endUserParameters,
  scopeParameters,
} from "./conversations.js";
import type { StoredEntry } from "./conversations.js";
import { inTransaction } from "./database.js";
import type { Queryable } from "./database.js";
import { storedDocumentDescriptionSchema } from "./entryCodec.js";
import type { ConversationScope } from "./entryCodec.js";
import { conversationDocumentData } from "./recordData.js";
import { openJSON, sealJSON, StoredDataIntegrityError } from "./sealedBox.js";
import type { RunningDocument } from "./runningTurns.js";

export interface DocumentContext extends ConversationScope {
  conversationID: string;
  documentID: string;
}

const storedDocumentSchema = z.strictObject({
  description: storedDocumentDescriptionSchema,
  segments: z
    .array(z.strictObject({ label: z.string().optional(), text: z.string() }))
    .optional(),
  cut: z.boolean(),
});

export type StoredDocumentRecord = z.output<typeof storedDocumentSchema>;

export const maxUnsentDocuments = 20;

export function endUserKey(context: ConversationScope): string {
  return `${context.organizationID}:${context.assistantID}:${context.endUserHash.toString("hex")}`;
}

export const unsentDocumentLifetimeMinutes = minimumRetentionMinutes;

const unsentCutoff = `now() - make_interval(mins => ${unsentDocumentLifetimeMinutes})`;

export const expiredUnsentDocuments = `DELETE FROM conversation_documents WHERE state <> 'sent' AND created_at < ${unsentCutoff}`;

export const abandonedConversationBatch = 500;

const abandoned = `c.opened_by_upload AND c.last_message_at IS NULL AND c.created_at < ${unsentCutoff}
     AND NOT EXISTS (SELECT 1 FROM conversation_entries e WHERE e.conversation_key = c.conversation_key)
     AND NOT EXISTS (SELECT 1 FROM conversation_documents d WHERE d.conversation_key = c.conversation_key)`;

/*
 * Deletes up to 500 of the Conversations an upload created that hold no
 * message and no document 15 minutes later, skipping rows another
 * transaction holds, and answers how many it locked. It locks them first,
 * then checks them again in a second statement, which sees what committed
 * meanwhile: a document reserved after the first statement started keeps
 * its Conversation.
 */
export async function deleteAbandonedConversations(pool: Pick<pg.Pool, "connect">): Promise<number> {
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query<{ conversation_key: string }>(
      `SELECT c.conversation_key FROM conversations c WHERE ${abandoned} LIMIT ${abandonedConversationBatch} FOR UPDATE SKIP LOCKED`,
    );
    if (rows.length > 0) {
      await client.query(`DELETE FROM conversations c WHERE c.conversation_key = ANY($1::bigint[]) AND ${abandoned}`, [rows.map((row) => row.conversation_key)]);
    }
    return rows.length;
  });
}

const joinDocuments = "d.conversation_key = c.conversation_key";

const endUserDocuments = `FROM conversation_documents d JOIN conversations c ON ${joinDocuments} WHERE c.organization_id = $1 AND c.assistant_id = $2 AND c.end_user_hash = $3`;

export function describedDocuments(entry: StoredEntry): DocumentDescription[] {
  if (entry.content.kind !== "endUserMessage") {
    return [];
  }
  return entry.content.documents ?? [];
}

function sealRecord(
  context: DocumentContext,
  record: StoredDocumentRecord,
): Buffer {
  return sealJSON(
    context.endUserKey,
    record,
    conversationDocumentData(context),
  );
}

function openRecord(
  context: DocumentContext,
  sealed: Buffer,
): StoredDocumentRecord {
  const record = openJSON(
    context.endUserKey,
    sealed,
    conversationDocumentData(context),
    storedDocumentSchema,
  );
  if (record.description.documentID !== context.documentID) {
    throw new StoredDataIntegrityError();
  }
  return record;
}

export type Reservation =
  | { kind: "reserved"; conversationKey: string }
  | { kind: "existing"; record: StoredDocumentRecord }
  | {
      kind:
        "documentProcessing" | "tooManyUnsentDocuments" | "conversationNotFound";
    };

export async function lockEndUserDocuments(db: Queryable, scope: ConversationScope): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`conversation_documents:${endUserKey(scope)}`]);
}

/*
 * Reserves a document ID in the End User's Conversation, creating the
 * Conversation without a message when it does not exist, under its row lock
 * and the End User's lock. A Conversation that the sweep deletes while this
 * waits for its lock is created again. A known ID answers what it holds, or that it is
 * still being read. An End User has at most 20 unsent documents for this
 * Assistant, counted with the reservation, so neither parallel uploads nor
 * many Conversations get past the limit. The documents of the End User's
 * admitted running messages, which runningDocuments names under the lock,
 * count as unsent once, since billing may still give them back; a message
 * that sends documents and its undo take the same lock. An ID that another
 * Browser Key of the same End User holds answers conversationNotFound.
 */
export async function reserveDocument(pool: pg.Pool, context: DocumentContext, runningDocuments: () => RunningDocument[]): Promise<Reservation> {
  return inTransaction(pool, async (client): Promise<Reservation> => {
    await lockEndUserDocuments(client, context);
    const existing = await client.query<{ content: Buffer | null }>(
      `SELECT d.content FROM conversation_documents d JOIN conversations c ON ${joinDocuments} WHERE ${joinedInScope} AND d.document_id = $5`,
      [...scopeParameters(context), context.conversationID, context.documentID],
    );
    const [found] = existing.rows;
    if (found?.content) {
      return { kind: "existing", record: openRecord(context, found.content) };
    }
    if (found) {
      return { kind: "documentProcessing" };
    }
    const running = runningDocuments();
    const counted = await client.query<{ unsent: number }>(
      `SELECT count(*) FILTER (WHERE d.state <> 'sent' OR (c.conversation_id, d.document_id) IN (SELECT * FROM unnest($4::uuid[], $5::uuid[])))::int AS unsent ${endUserDocuments}`,
      [...endUserParameters(context), running.map((document) => document.conversationID), running.map((document) => document.documentID)],
    );
    if ((counted.rows[0]?.unsent ?? 0) >= maxUnsentDocuments) {
      return { kind: "tooManyUnsentDocuments" };
    }
    let opened = await insertConversation(client, context, context.conversationID);
    let locked = await lockConversation(client, context, context.conversationID);
    if (!locked) {
      opened = await insertConversation(client, context, context.conversationID);
      locked = await lockConversation(client, context, context.conversationID);
    }
    if (!locked && context.browserKeyDigest === null) {
      throw new Error("The Conversation was inserted and locked in this transaction");
    }
    if (!locked) {
      return { kind: "conversationNotFound" };
    }
    if (opened) {
      await client.query("UPDATE conversations SET opened_by_upload = true WHERE conversation_key = $1", [locked.conversationKey]);
    }
    await client.query("INSERT INTO conversation_documents (conversation_key, document_id, organization_id, state) VALUES ($1, $2, $3, 'processing')", [locked.conversationKey, context.documentID, context.organizationID]);
    return { kind: "reserved", conversationKey: locked.conversationKey };
  });
}

/*
 * Stores a read document in place of its reservation. Answers false when the
 * reservation is gone: the Conversation was deleted or the End User erased
 * while the document was read, or the reservation expired.
 */
export async function completeDocument(
  pool: pg.Pool,
  context: DocumentContext,
  conversationKey: string,
  record: StoredDocumentRecord,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    "UPDATE conversation_documents SET state = 'ready', content = $3 WHERE conversation_key = $1 AND document_id = $2 AND state = 'processing'",
    [conversationKey, context.documentID, sealRecord(context, record)],
  );
  return rowCount === 1;
}

export async function dropReservation(
  pool: pg.Pool,
  conversationKey: string,
  documentID: string,
): Promise<void> {
  await pool.query(
    "DELETE FROM conversation_documents WHERE conversation_key = $1 AND document_id = $2 AND state = 'processing'",
    [conversationKey, documentID],
  );
}

/*
 * Locks the documents a message names, in its order, under the
 * Conversation's row lock held by the caller. Answers undefined when any of
 * them is not ready in this Conversation, then changes nothing.
 */
export async function readyDocuments(
  client: Queryable,
  scope: ConversationScope,
  conversationID: string,
  conversationKey: string,
  documentIDs: string[],
): Promise<StoredDocumentRecord[] | undefined> {
  const { rows } = await client.query<{ document_id: string; content: Buffer }>(
    "SELECT document_id, content FROM conversation_documents WHERE conversation_key = $1 AND document_id = ANY($2::uuid[]) AND state = 'ready' FOR UPDATE",
    [conversationKey, documentIDs],
  );
  if (rows.length !== documentIDs.length) {
    return undefined;
  }
  const byID = new Map(rows.map((row) => [row.document_id, row.content]));
  return documentIDs.map((documentID) =>
    openRecord(
      { ...scope, conversationID, documentID },
      byID.get(documentID) ?? Buffer.alloc(0),
    ),
  );
}

export async function markSent(
  client: Queryable,
  conversationKey: string,
  sequence: number,
  documentIDs: string[],
): Promise<void> {
  for (const [position, documentID] of documentIDs.entries()) {
    await client.query(
      "UPDATE conversation_documents SET state = 'sent', sequence = $3, position = $4 WHERE conversation_key = $1 AND document_id = $2 AND state = 'ready'",
      [conversationKey, documentID, sequence, position],
    );
  }
}

/*
 * Reads the documents of the given End User messages. Each message must have
 * exactly the documents its sealed entry describes, in order, each with a
 * description equal to the entry's; anything else is tampering.
 */
export async function documentsOf(
  db: Queryable,
  scope: ConversationScope,
  conversationID: string,
  entries: StoredEntry[],
): Promise<Map<number, StoredDocumentRecord[]>> {
  const described = entries.filter(
    (entry) => describedDocuments(entry).length > 0,
  );
  const documents = new Map<number, StoredDocumentRecord[]>(
    described.map((entry) => [entry.sequence, []]),
  );
  if (described.length === 0) {
    return documents;
  }
  const { rows } = await db.query<{
    document_id: string;
    sequence: number;
    position: number;
    content: Buffer;
  }>(
    `SELECT d.document_id, d.sequence, d.position, d.content
       FROM conversation_documents d JOIN conversations c ON ${joinDocuments}
      WHERE ${joinedInScope} AND d.state = 'sent' AND d.sequence = ANY($5::int[])
      ORDER BY d.sequence, d.position`,
    [
      ...scopeParameters(scope),
      conversationID,
      described.map((entry) => entry.sequence),
    ],
  );
  for (const row of rows) {
    const found = documents.get(row.sequence) ?? [];
    if (row.position !== found.length) {
      throw new StoredDataIntegrityError();
    }
    found.push(
      openRecord(
        { ...scope, conversationID, documentID: row.document_id },
        row.content,
      ),
    );
  }
  for (const entry of described) {
    const expected = describedDocuments(entry);
    const found = documents.get(entry.sequence) ?? [];
    if (
      found.length !== expected.length ||
      found.some(
        (record, position) =>
          !isDeepStrictEqual(record.description, expected[position]),
      )
    ) {
      throw new StoredDataIntegrityError();
    }
  }
  return documents;
}

/*
 * Removes a document of the End User's Conversation that no message took.
 * Answers false when there is none: unknown, already sent or expired.
 */
export async function deleteUnsentDocument(pool: pg.Pool, context: DocumentContext): Promise<boolean> {
  const { rowCount } = await pool.query(
    `DELETE FROM conversation_documents d USING conversations c WHERE ${joinDocuments} AND ${joinedInScope} AND d.document_id = $5 AND d.state <> 'sent'`,
    [...scopeParameters(context), context.conversationID, context.documentID],
  );
  return rowCount === 1;
}
