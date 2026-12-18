import type { Hono } from "hono";
import { z } from "zod";
import type pg from "pg";
import { accessIssues, documentSchemaFor } from "./assistantDocument.js";
import type { AssistantDocument, DocumentIssue } from "./assistantDocument.js";
import { createAssistant, deleteAssistant, listAssistants, readAssistant, readUpdatedAt, replaceAssistant } from "./assistants.js";
import type { Scope, StoredAssistant } from "./assistants.js";
import { requireCredential } from "./authentication.js";
import type { Catalogue } from "./catalogue.js";
import type { KeyAccess } from "./authentication.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import { parseUUID } from "./fieldSchemas.js";
import type { AppContext, Environment, Http } from "./http.js";
import type { RealtimeDictations } from "./realtimeDictations.js";
import type { Keyring } from "./rootKey.js";
import { StoredDataIntegrityError } from "./sealedBox.js";

const collectionRoute = "/v1/assistants";
const checkRoute = "/v1/assistants/check";
const ifUpdatedAtSchema = z.iso.datetime().optional();
const itemRoute = "/v1/assistants/:assistantID";
const maxDocumentBytes = 256 * 1024;

export function registerAssistantRoutes(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; verifierKey: Buffer; keyring: Keyring; catalogue: Catalogue; memberAuth: MemberAuthSettings | undefined; realtime: Pick<RealtimeDictations, "assistantChanged"> }): void {
  const { pool, verifierKey, keyring } = dependencies;
  const createSchema = documentSchemaFor(dependencies.catalogue, "create");
  const replaceSchema = documentSchemaFor(dependencies.catalogue, "replace");
  const requireAccess = (access: KeyAccess) => requireCredential(http, pool, verifierKey, dependencies.memberAuth, access, "apiKeyOrMember");
  const invalidAccess = (context: AppContext, issues: DocumentIssue[]) => http.invalid(context, issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })));
  const readReplaced = async (scope: Scope, assistantID: string): Promise<StoredAssistant | "unreadable" | undefined> => {
    try {
      return await readAssistant(pool, keyring, scope, assistantID);
    } catch (error) {
      if (error instanceof StoredDataIntegrityError) {
        return "unreadable";
      }
      throw error;
    }
  };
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
      return http.invalid(context, [{ path: "ifUpdatedAt", message: "ifUpdatedAt is an ISO 8601 date and time, as updatedAt gives it" }]);
    }
    const document = await http.readBody(context, replaceSchema);
    if (document instanceof Response) {
      return document;
    }
    const principal = context.get("principal");
    const assistantID = parseUUID(context.req.param("assistantID") ?? "");
    let stored: StoredAssistant | "unreadable" | undefined;
    if (assistantID) {
      stored = await readReplaced(principal, assistantID);
    }
    if (!assistantID || !stored) {
      return http.fail(context, 404, "assistantNotFound");
    }
    let merged: AssistantDocument = { ...document, access: document.access ?? "endUser" };
    let guard = ifUpdatedAt.data;
    if (stored === "unreadable") {
      guard ??= await readUpdatedAt(pool, principal, assistantID);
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
    const issues = accessIssues(merged);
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
