import { contextualUpdatesRequestSchema, maxContextualUpdatesJSONBytes } from "@wisp-embed/protocol/contextualUpdate";
import { createConversationRequestSchema } from "@wisp-embed/protocol/conversation";
import type { ConversationPage, ConversationRecord as PublicConversation, Entry } from "@wisp-embed/protocol/conversation";
import type { Hono } from "hono";
import type pg from "pg";
import { z } from "zod";
import { preflight, requireSessionToken, varyOnOrigin } from "./browserAccess.js";
import { readImage } from "./conversationImages.js";
import { createConversation, deleteConversation, listConversations, readConversation, storeContextualUpdates } from "./conversations.js";
import type { ConversationListing, ConversationRecord, ListPosition, StoredEntry } from "./conversations.js";
import { parseUUID, uuidSchema } from "./fieldSchemas.js";
import type { AppContext, Environment, Http } from "./http.js";
import type { Keyring } from "./rootKey.js";

const collectionRoute = "/v1/assistants/:assistantID/conversations";
const itemRoute = "/v1/assistants/:assistantID/conversations/:conversationID";
const updatesRoute = "/v1/assistants/:assistantID/conversations/:conversationID/contextual-updates";
const imageRoute = "/v1/assistants/:assistantID/conversations/:conversationID/images/:sequence/:position";
const pageSize = 20;
const indexPattern = /^(0|[1-9][0-9]{0,8})$/;

const positionSchema = z.strictObject({ lastMessageAt: z.string().min(1).max(64), conversationID: uuidSchema });
const cursorIssue = [{ path: "cursor", message: "The cursor is not one this service gave" }];

function encodeCursor(position: ListPosition): string {
  return Buffer.from(JSON.stringify(position), "utf8").toString("base64url");
}

function decodeCursor(cursor: string): ListPosition | undefined {
  try {
    return positionSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
  } catch {
    return undefined;
  }
}

async function creationRequest(http: Http, context: AppContext): Promise<z.output<typeof createConversationRequestSchema> | Response> {
  if ((await context.req.text()) === "") {
    return {};
  }
  return http.readBody(context, collectionRoute, createConversationRequestSchema);
}

function publicEntry(entry: StoredEntry, last: boolean): Entry {
  const base = { sequence: entry.sequence, turnID: entry.turnID, createdAt: entry.createdAt };
  if (entry.content.kind === "toolCalls") {
    return { ...base, ...entry.content, outstanding: last };
  }
  if (entry.content.kind === "endUserMessage" && entry.content.images) {
    const images = entry.content.images.map((image) => ({ mediaType: image.mediaType, byteLength: image.byteLength }));
    return { ...base, kind: "endUserMessage", text: entry.content.text, images };
  }
  return { ...base, ...entry.content };
}

function pathIndex(value: string): number | undefined {
  if (!indexPattern.test(value)) {
    return undefined;
  }
  return Number(value);
}

function publicRecord(record: ConversationRecord): PublicConversation {
  return { ...record, entries: record.entries.map((entry, index) => publicEntry(entry, index === record.entries.length - 1)) };
}

export function registerConversationRoutes(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; sessionTokenKey: Buffer; keyring: Keyring }): void {
  const { pool } = dependencies;
  const admit = (route: string) => requireSessionToken(http, dependencies, route);
  app.options(collectionRoute, preflight(http, dependencies, collectionRoute, ["GET", "POST"]));
  app.options(itemRoute, preflight(http, dependencies, itemRoute, ["GET", "DELETE"]));
  app.options(updatesRoute, preflight(http, dependencies, updatesRoute, ["POST"]));
  app.options(imageRoute, preflight(http, dependencies, imageRoute, ["GET"]));
  app.post(collectionRoute, varyOnOrigin, admit(collectionRoute), http.limitBody(collectionRoute, maxContextualUpdatesJSONBytes), async (context) => {
    const request = await creationRequest(http, context);
    if (request instanceof Response) {
      return request;
    }
    return http.reply(context, collectionRoute, 201, "completed", await createConversation(pool, context.get("admission").scope, request.contextualUpdates ?? []));
  });
  app.get(collectionRoute, varyOnOrigin, admit(collectionRoute), async (context) => {
    const cursor = context.req.query("cursor");
    let after: ListPosition | undefined;
    if (cursor !== undefined) {
      after = decodeCursor(cursor);
      if (!after) {
        return http.invalid(context, collectionRoute, cursorIssue);
      }
    }
    let page: ConversationListing;
    try {
      page = await listConversations(pool, context.get("admission").scope, after, pageSize);
    } catch (error) {
      if (after && (error as { code?: string }).code?.startsWith("22")) {
        return http.invalid(context, collectionRoute, cursorIssue);
      }
      throw error;
    }
    let nextCursor: string | undefined;
    if (page.next) {
      nextCursor = encodeCursor(page.next);
    }
    const body: ConversationPage = { conversations: page.conversations, nextCursor };
    return http.reply(context, collectionRoute, 200, "completed", body);
  });
  app.get(itemRoute, varyOnOrigin, admit(itemRoute), async (context) => {
    const conversationID = parseUUID(context.req.param("conversationID"));
    let record: ConversationRecord | undefined;
    if (conversationID) {
      record = await readConversation(pool, context.get("admission").scope, conversationID);
    }
    if (!record) {
      return http.fail(context, itemRoute, 404, "conversationNotFound");
    }
    return http.reply(context, itemRoute, 200, "completed", publicRecord(record));
  });
  app.delete(itemRoute, varyOnOrigin, admit(itemRoute), async (context) => {
    const conversationID = parseUUID(context.req.param("conversationID"));
    let deleted = false;
    if (conversationID) {
      deleted = await deleteConversation(pool, context.get("admission").scope, conversationID);
    }
    if (!deleted) {
      return http.fail(context, itemRoute, 404, "conversationNotFound");
    }
    return http.noContent(context, itemRoute);
  });
  app.post(updatesRoute, varyOnOrigin, admit(updatesRoute), http.limitBody(updatesRoute, maxContextualUpdatesJSONBytes), async (context) => {
    const request = await http.readBody(context, updatesRoute, contextualUpdatesRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    const conversationID = parseUUID(context.req.param("conversationID"));
    let stored = false;
    if (conversationID) {
      stored = await storeContextualUpdates(pool, context.get("admission").scope, conversationID, request.contextualUpdates);
    }
    if (!stored) {
      return http.fail(context, updatesRoute, 404, "conversationNotFound");
    }
    return http.noContent(context, updatesRoute);
  });
  app.get(imageRoute, varyOnOrigin, admit(imageRoute), async (context) => {
    const conversationID = parseUUID(context.req.param("conversationID"));
    const sequence = pathIndex(context.req.param("sequence"));
    const position = pathIndex(context.req.param("position"));
    let image: Awaited<ReturnType<typeof readImage>>;
    if (conversationID && sequence !== undefined && position !== undefined) {
      image = await readImage(pool, context.get("admission").scope, conversationID, sequence, position);
    }
    if (!image) {
      return http.fail(context, imageRoute, 404, "imageNotFound");
    }
    http.record(context, imageRoute, 200, "completed");
    return context.body(new Uint8Array(image.bytes), 200, { "content-type": image.mediaType, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  });
}
