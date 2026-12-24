import type { Hono } from "hono";
import { z } from "zod";
import type pg from "pg";
import { accessIssues, documentSchemaFor, publicAccessWithBackend } from "./assistantDocument.js";
import type { AssistantDocument, DocumentIssue } from "./assistantDocument.js";
import { createAssistant, deleteAssistant, listAssistants, readAssistant, readReplaced, replaceAssistant } from "./assistants.js";
import type { StoredAssistant } from "./assistants.js";
import { isPanelOrigin } from "@usewisp/embed-protocol/panelOrigin";
import { requireCredential } from "./authentication.js";
import type { Catalogue } from "./catalogue.js";
import type { KeyAccess } from "./authentication.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import { parseUUID } from "./fieldSchemas.js";
import type { AppContext, Environment, Http } from "./http.js";
import type { RealtimeDictations } from "./realtimeDictations.js";
import type { Keyring } from "./rootKey.js";

const collectionRoute = "/v1/assistants";
const checkRoute = "/v1/assistants/check";
const ifUpdatedAtSchema = z.iso.datetime().optional();
const itemRoute = "/v1/assistants/:assistantID";
const publicAccessRoute = "/v1/assistants/:assistantID/public-access";
const publicAccessSchema = z.object({ publicAccess: z.boolean() }).strict();
const publicAccessAttempts = 3;
const maxDocumentBytes = 256 * 1024;

export function registerAssistantRoutes(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; verifierKey: Buffer; keyring: Keyring; catalogue: Catalogue; memberAuth: MemberAuthSettings | undefined; panelBase?: string; realtime: Pick<RealtimeDictations, "assistantChanged"> }): void {
  const { pool, verifierKey, keyring } = dependencies;
  const createSchema = documentSchemaFor(dependencies.catalogue, "create");
  const replaceSchema = documentSchemaFor(dependencies.catalogue, "replace");
  const reservedOrigin = (document: Pick<AssistantDocument, "allowedOrigins">): DocumentIssue[] => {
    const { panelBase } = dependencies;
    if (panelBase === undefined || !document.allowedOrigins.some((origin) => isPanelOrigin(panelBase, origin))) {
      return [];
    }
    return [{ path: ["allowedOrigins"], message: "An origin of the panel host is reserved: list the site that shows the panel" }];
  };
  const requireAccess = (access: KeyAccess) => requireCredential(http, pool, verifierKey, dependencies.memberAuth, access, "apiKeyOrMember");
  const invalidAccess = (context: AppContext, issues: DocumentIssue[]) => http.invalid(context, issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })));
  const invalidIfUpdatedAt = (context: AppContext) => http.invalid(context, [{ path: "ifUpdatedAt", message: "ifUpdatedAt is an ISO 8601 date and time, as updatedAt gives it" }]);
  const withAssistantID = async <T>(context: AppContext, use: (assistantID: string) => Promise<T>): Promise<T | undefined> => {
    const assistantID = parseUUID(context.req.param("assistantID") ?? "");
    if (!assistantID) {
      return undefined;
    }
    return use(assistantID);
  };

  app.post(collectionRoute, requireAccess("fullAccess"), http.limitBody(maxDocumentBytes), async (context) => {
    const document = await http.readBody(context, createSchema);
    if (document instanceof Response) {
      return document;
    }
    const reserved = reservedOrigin(document);
    if (reserved.length > 0) {
      return invalidAccess(context, reserved);
    }
    return http.reply(context, 201, await createAssistant(pool, keyring, context.get("principal").organizationID, { ...document, access: document.access ?? "endUser" }));
  });
  app.post(checkRoute, requireAccess("fullAccess"), http.limitBody(maxDocumentBytes), async (context) => {
    const document = await http.readBody(context, replaceSchema);
    if (document instanceof Response) {
      return document;
    }
    if (document.access === undefined) {
      if (document.publicAccess !== undefined) {
        return invalidAccess(context, [{ path: ["publicAccess"], message: "The dry run checks publicAccess only with access" }]);
      }
      return http.noContent(context);
    }
    const issues = accessIssues({ ...document, access: document.access });
    if (issues.length > 0) {
      return invalidAccess(context, issues);
    }
    return http.noContent(context);
  });
  app.get(collectionRoute, requireAccess("anyKey"), async (context) => {
    return http.reply(context, 200, { assistants: await listAssistants(pool, keyring, context.get("principal")) });
  });
  app.get(itemRoute, requireAccess("anyKey"), async (context) => {
    const assistant = await withAssistantID(context, (assistantID) => readAssistant(pool, keyring, context.get("principal"), assistantID));
    if (!assistant) {
      return http.fail(context, 404, "assistantNotFound");
    }
    return http.reply(context, 200, assistant);
  });
  app.put(itemRoute, requireAccess("anyKey"), http.limitBody(maxDocumentBytes), async (context) => {
    const ifUpdatedAt = ifUpdatedAtSchema.safeParse(context.req.query("ifUpdatedAt"));
    if (!ifUpdatedAt.success) {
      return invalidIfUpdatedAt(context);
    }
    const document = await http.readBody(context, replaceSchema);
    if (document instanceof Response) {
      return document;
    }
    const principal = context.get("principal");
    const assistantID = parseUUID(context.req.param("assistantID") ?? "");
    let stored: StoredAssistant | { unreadableAt: string } | undefined;
    if (assistantID) {
      stored = await readReplaced(pool, keyring, principal, assistantID);
    }
    if (!assistantID || !stored) {
      return http.fail(context, 404, "assistantNotFound");
    }
    let merged: AssistantDocument = { ...document, access: document.access ?? "endUser" };
    let guard = ifUpdatedAt.data;
    if ("unreadableAt" in stored) {
      guard ??= stored.unreadableAt;
    } else {
      if (document.access !== undefined && document.access !== stored.document.access) {
        return http.fail(context, 409, "accessModeImmutable");
      }
      merged = { ...document, access: stored.document.access };
      if (document.publicAccess === undefined && stored.document.publicAccess !== undefined) {
        merged.publicAccess = stored.document.publicAccess;
        guard ??= stored.updatedAt;
      }
    }
    const issues = [...accessIssues(merged), ...reservedOrigin(merged)];
    if (issues.length > 0) {
      return invalidAccess(context, issues);
    }
    const assistant = await replaceAssistant(pool, keyring, principal, assistantID, merged, guard);
    if (assistant === "changed") {
      return http.fail(context, 409, "assistantChanged");
    }
    if (!assistant) {
      return http.fail(context, 404, "assistantNotFound");
    }
    dependencies.realtime.assistantChanged(context.get("principal").organizationID, assistant.assistantID, assistant);
    return http.reply(context, 200, assistant);
  });
  app.put(publicAccessRoute, requireAccess("anyKey"), http.limitBody(1024), async (context) => {
    const body = await http.readBody(context, publicAccessSchema);
    if (body instanceof Response) {
      return body;
    }
    const principal = context.get("principal");
    const assistantID = parseUUID(context.req.param("assistantID") ?? "");
    if (!assistantID) {
      return http.fail(context, 404, "assistantNotFound");
    }
    const ifUpdatedAt = ifUpdatedAtSchema.safeParse(context.req.query("ifUpdatedAt"));
    if (!ifUpdatedAt.success) {
      return invalidIfUpdatedAt(context);
    }
    for (let attempt = 0; attempt < publicAccessAttempts; attempt += 1) {
      const stored = await readAssistant(pool, keyring, principal, assistantID);
      if (!stored) {
        return http.fail(context, 404, "assistantNotFound");
      }
      if (ifUpdatedAt.data !== undefined && Date.parse(ifUpdatedAt.data) !== Date.parse(stored.updatedAt)) {
        return http.fail(context, 409, "assistantChanged");
      }
      if (stored.document.access !== "noBackend") {
        return invalidAccess(context, [publicAccessWithBackend]);
      }
      if (stored.document.publicAccess === body.publicAccess) {
        return http.reply(context, 200, stored);
      }
      const document = { ...stored.document, publicAccess: body.publicAccess };
      if (body.publicAccess) {
        const issues = accessIssues(document);
        if (issues.length > 0) {
          return invalidAccess(context, issues);
        }
      }
      const assistant = await replaceAssistant(pool, keyring, principal, assistantID, document, ifUpdatedAt.data ?? stored.updatedAt, stored.modelWithdrawal);
      if (assistant === "changed" && ifUpdatedAt.data !== undefined) {
        return http.fail(context, 409, "assistantChanged");
      }
      if (assistant === "changed") {
        continue;
      }
      if (!assistant) {
        return http.fail(context, 404, "assistantNotFound");
      }
      dependencies.realtime.assistantChanged(principal.organizationID, assistant.assistantID, assistant);
      return http.reply(context, 200, assistant);
    }
    return http.fail(context, 409, "assistantChanged");
  });
  app.delete(itemRoute, requireAccess("anyKey"), async (context) => {
    const deleted = await withAssistantID(context, async (assistantID) => {
      const found = await deleteAssistant(pool, context.get("principal"), assistantID);
      if (found) {
        dependencies.realtime.assistantChanged(context.get("principal").organizationID, assistantID, undefined);
      }
      return found;
    });
    if (!deleted) {
      return http.fail(context, 404, "assistantNotFound");
    }
    return http.noContent(context);
  });
}
