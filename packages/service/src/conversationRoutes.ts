import { contextualUpdatesRequestSchema, maxContextualUpdatesJSONBytes } from "@usewisp/embed-protocol/contextualUpdate";
import type { ConversationPage, ConversationRecord as PublicConversation, Entry } from "@usewisp/embed-protocol/conversation";
import type { Hono } from "hono";
import type pg from "pg";
import { z } from "zod";
import { requireSessionToken } from "./browserAccess.js";
import { readImage } from "./conversationImages.js";
import { deleteConversation, listConversations, readConversation, storeContextualUpdates } from "./conversations.js";
import type { ConversationListing, ConversationRecord, ListPosition, StoredEntry } from "./conversations.js";
import { cursorIssue, decodeCursor, encodeCursor, isDataException } from "./cursors.js";
import { inTransaction } from "./database.js";
import { lockEndUserDocuments } from "./documentStore.js";
import { parseUUID, uuidSchema } from "./fieldSchemas.js";
import type { Environment, Http } from "./http.js";
import type { Keyring } from "./rootKey.js";
import { disconnectGraceMs, runningKey } from "./runningTurns.js";
import type { RunningTurns } from "./runningTurns.js";
import type { ConversationScope } from "./entryCodec.js";

const collectionRoute = "/v1/assistants/:assistantID/conversations";
const itemRoute = "/v1/assistants/:assistantID/conversations/:conversationID";
const updatesRoute = "/v1/assistants/:assistantID/conversations/:conversationID/contextual-updates";
const imageRoute = "/v1/assistants/:assistantID/conversations/:conversationID/images/:sequence/:position";
const pageSize = 20;
const indexPattern = /^(0|[1-9][0-9]{0,8})$/;

const positionSchema = z.strictObject({ lastMessageAt: z.string().min(1).max(64), conversationID: uuidSchema });

function publicEntry(entry: StoredEntry, last: boolean): Entry {
  const base: { sequence: number; turnID: string; messageID?: string; createdAt: string } = { sequence: entry.sequence, turnID: entry.turnID, createdAt: entry.createdAt };
  if (entry.messageID) {
    base.messageID = entry.messageID;
  }
  if (entry.content.kind === "toolCalls") {
    return { ...base, ...entry.content, outstanding: last };
  }
  if (entry.content.kind === "endUserMessage" && entry.content.images) {
    const images = entry.content.images.map((image) => ({ mediaType: image.mediaType, byteLength: image.byteLength }));
    return { ...base, ...entry.content, images };
  }
  return { ...base, ...entry.content };
}

function pathIndex(value: string): number | undefined {
  if (!indexPattern.test(value)) {
    return undefined;
  }
  return Number(value);
}

function publicRecord(record: ConversationRecord, runningMessageID: string | null): PublicConversation {
  return { ...record, runningMessageID, entries: record.entries.map((entry, index) => publicEntry(entry, index === record.entries.length - 1)) };
}

/*
 * Reads a Conversation and the Turn running on it together, under the
 * shared side of its running lock, so neither an acceptance nor a
 * settlement lands between the snapshot and the note. A Conversation absent
 * from the database while the Turn that creates it runs reads as empty,
 * named by that Turn and dated by its acceptance. Until a running message
 * Turn has sent turn.started, its message is left out, since a billing
 * limit may still take it back. Reading a Turn whose browser left renews
 * its lease, as the read is that browser recovering it.
 */
/*
 * Deletes one of the End User's Conversations once a Turn being admitted on
 * it and a document being reserved in it are stored, so neither brings the
 * Conversation back after the deletion answers.
 */
async function deleteSettled(pool: pg.Pool, runningTurns: RunningTurns, scope: ConversationScope, conversationID: string): Promise<boolean> {
  return runningTurns.exclusive(runningKey(scope, conversationID), () =>
    inTransaction(pool, async (client) => {
      await lockEndUserDocuments(client, scope);
      return deleteConversation(client, scope, conversationID);
    }),
  );
}

async function readWithRunning(pool: pg.Pool, runningTurns: RunningTurns, scope: ConversationScope, conversationID: string): Promise<PublicConversation | undefined> {
  const key = runningKey(scope, conversationID);
  return runningTurns.shared(key, async () => {
    const record = await readConversation(pool, scope, conversationID);
    const note = runningTurns.note(key);
    const runningMessageID = note?.messageID ?? null;
    if (note?.leaseUntil !== undefined) {
      note.leaseUntil = performance.now() + disconnectGraceMs;
    }
    if (record && note && !note.opened) {
      return publicRecord({ ...record, entries: record.entries.filter((entry) => entry.content.kind !== "endUserMessage" || entry.turnID !== note.admittedTurnID) }, runningMessageID);
    }
    if (record) {
      return publicRecord(record, runningMessageID);
    }
    if (note?.creates) {
      return { conversationID, title: null, createdAt: note.acceptedAt.toISOString(), lastMessageAt: null, runningMessageID: note.messageID, entries: [] };
    }
    return undefined;
  });
}

export function registerConversationRoutes(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; sessionTokenKey: Buffer; keyring: Keyring; runningTurns: RunningTurns }): void {
  const { pool, runningTurns } = dependencies;
  const admit = requireSessionToken(http, dependencies, "admit");
  const admitActive = requireSessionToken(http, dependencies);
  app.get(collectionRoute, admit, async (context) => {
    const cursor = context.req.query("cursor");
    let after: ListPosition | undefined;
    if (cursor !== undefined) {
      after = decodeCursor(cursor, positionSchema);
      if (!after) {
        return http.invalid(context, cursorIssue);
      }
    }
    let page: ConversationListing;
    try {
      page = await listConversations(pool, context.get("admission").scope, after, pageSize);
    } catch (error) {
      if (after && isDataException(error)) {
        return http.invalid(context, cursorIssue);
      }
      throw error;
    }
    let nextCursor: string | undefined;
    if (page.next) {
      nextCursor = encodeCursor(page.next);
    }
    const body: ConversationPage = { conversations: page.conversations, nextCursor };
    return http.reply(context, 200, body);
  });
  app.get(itemRoute, admit, async (context) => {
    const conversationID = parseUUID(context.req.param("conversationID"));
    let record: PublicConversation | undefined;
    if (conversationID) {
      record = await readWithRunning(pool, runningTurns, context.get("admission").scope, conversationID);
    }
    if (!record) {
      return http.fail(context, 404, "conversationNotFound");
    }
    return http.reply(context, 200, record);
  });
  app.delete(itemRoute, admit, async (context) => {
    const conversationID = parseUUID(context.req.param("conversationID"));
    let deleted = false;
    if (conversationID) {
      deleted = await deleteSettled(pool, runningTurns, context.get("admission").scope, conversationID);
    }
    if (!deleted) {
      return http.fail(context, 404, "conversationNotFound");
    }
    return http.noContent(context);
  });
  app.post(updatesRoute, admitActive, http.limitBody(maxContextualUpdatesJSONBytes), async (context) => {
    const request = await http.readBody(context, contextualUpdatesRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    const conversationID = parseUUID(context.req.param("conversationID"));
    let stored = false;
    if (conversationID) {
      stored = await storeContextualUpdates(pool, context.get("admission").scope, conversationID, request.contextualUpdates);
    }
    if (!stored) {
      return http.fail(context, 404, "conversationNotFound");
    }
    return http.noContent(context);
  });
  app.get(imageRoute, admit, async (context) => {
    const conversationID = parseUUID(context.req.param("conversationID"));
    const sequence = pathIndex(context.req.param("sequence"));
    const position = pathIndex(context.req.param("position"));
    let image: Awaited<ReturnType<typeof readImage>>;
    if (conversationID && sequence !== undefined && position !== undefined) {
      image = await readImage(pool, context.get("admission").scope, conversationID, sequence, position);
    }
    if (!image) {
      return http.fail(context, 404, "imageNotFound");
    }
    return context.body(new Uint8Array(image.bytes), 200, { "content-type": image.mediaType, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  });
}
