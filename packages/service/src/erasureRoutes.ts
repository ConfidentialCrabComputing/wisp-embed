import type { Hono } from "hono";
import type pg from "pg";
import { z } from "zod";
import { readAssistant } from "./assistants.js";
import type { StoredAssistant } from "./assistants.js";
import { requireCredential } from "./authentication.js";
import { cursorIssue, decodeCursor, encodeCursor, isDataException } from "./cursors.js";
import { deleteEndUserConversations, listEndUserConversations } from "./endUserConversations.js";
import type { ActivityPosition, EndUserConversationPage } from "./endUserConversations.js";
import { conversationScope } from "./entryCodec.js";
import type { ConversationScope } from "./entryCodec.js";
import { endUserIDSchema, parseUUID, uuidSchema } from "./fieldSchemas.js";
import type { AppContext, Environment, Http } from "./http.js";
import type { Keyring } from "./rootKey.js";
import type { MemberAuthSettings } from "./memberTokens.js";

const searchRoute = "/v1/assistants/:assistantID/end-user-conversations/search";
const deleteRoute = "/v1/assistants/:assistantID/end-user-conversations/delete";

const searchSchema = z.strictObject({ endUserID: endUserIDSchema, cursor: z.string().min(1).max(512).optional(), limit: z.int().min(1).max(100).default(50) });
const deleteSchema = z.strictObject({ endUserID: endUserIDSchema, conversationIDs: z.array(uuidSchema).min(1).max(100).optional() });
const positionSchema = z.strictObject({ activityAt: z.string().min(1).max(64), conversationID: uuidSchema });

interface Dependencies {
  pool: pg.Pool;
  verifierKey: Buffer;
  keyring: Keyring;
  memberAuth: MemberAuthSettings | undefined;
}

async function endUserScope(context: AppContext, dependencies: Dependencies, endUserID: string): Promise<ConversationScope | undefined> {
  const principal = context.get("principal");
  const assistantID = parseUUID(context.req.param("assistantID") ?? "");
  let assistant: StoredAssistant | undefined;
  if (assistantID) {
    assistant = await readAssistant(dependencies.pool, dependencies.keyring, principal, assistantID);
  }
  if (!assistant) {
    return undefined;
  }
  return conversationScope(dependencies.keyring, { organizationID: principal.organizationID, assistantID: assistant.assistantID, endUserID });
}

export function registerErasureRoutes(app: Hono<Environment>, http: Http, dependencies: Dependencies): void {
  const { pool, verifierKey } = dependencies;
  const requireAnyKey = requireCredential(http, pool, verifierKey, dependencies.memberAuth, "anyKey", "apiKeyOnly");
  app.post(searchRoute, requireAnyKey, http.limitBody(), async (context) => {
    const request = await http.readBody(context, searchSchema);
    if (request instanceof Response) {
      return request;
    }
    let after: ActivityPosition | undefined;
    if (request.cursor !== undefined) {
      after = decodeCursor(request.cursor, positionSchema);
      if (!after) {
        return http.invalid(context, cursorIssue);
      }
    }
    const scope = await endUserScope(context, dependencies, request.endUserID);
    if (!scope) {
      return http.fail(context, 404, "assistantNotFound");
    }
    let page: EndUserConversationPage;
    try {
      page = await listEndUserConversations(pool, scope, after, request.limit);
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
    return http.reply(context, 200, { conversations: page.conversations, nextCursor });
  });
  app.post(deleteRoute, requireAnyKey, http.limitBody(), async (context) => {
    const request = await http.readBody(context, deleteSchema);
    if (request instanceof Response) {
      return request;
    }
    const scope = await endUserScope(context, dependencies, request.endUserID);
    if (!scope) {
      return http.fail(context, 404, "assistantNotFound");
    }
    let conversationIDs: string[] | undefined;
    if (request.conversationIDs) {
      conversationIDs = [...new Set(request.conversationIDs)];
    }
    return http.reply(context, 200, { deletedCount: await deleteEndUserConversations(pool, scope, conversationIDs) });
  });
}
