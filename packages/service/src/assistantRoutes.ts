import type { Hono } from "hono";
import type pg from "pg";
import { documentSchemaFor } from "./assistantDocument.js";
import { createAssistant, deleteAssistant, listAssistants, readAssistant, replaceAssistant } from "./assistants.js";
import { requireKey } from "./authentication.js";
import type { Catalogue } from "./catalogue.js";
import type { KeyAccess } from "./authentication.js";
import { parseUUID } from "./fieldSchemas.js";
import type { AppContext, Environment, Http } from "./http.js";
import type { Keyring } from "./rootKey.js";

const collectionRoute = "/v1/assistants";
const itemRoute = "/v1/assistants/:assistantID";
const maxDocumentBytes = 256 * 1024;

export function registerAssistantRoutes(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; verifierKey: Buffer; keyring: Keyring; catalogue: Catalogue }): void {
  const { pool, verifierKey, keyring } = dependencies;
  const createSchema = documentSchemaFor(dependencies.catalogue, "create");
  const replaceSchema = documentSchemaFor(dependencies.catalogue, "replace");
  const requireAccess = (route: string, access: KeyAccess) => requireKey(http, pool, verifierKey, route, access);
  const withAssistantID = async <T>(context: AppContext, use: (assistantID: string) => Promise<T>): Promise<T | undefined> => {
    const assistantID = parseUUID(context.req.param("assistantID") ?? "");
    if (!assistantID) {
      return undefined;
    }
    return use(assistantID);
  };

  app.post(collectionRoute, requireAccess(collectionRoute, "fullAccess"), http.limitBody(collectionRoute, maxDocumentBytes), async (context) => {
    const document = await http.readBody(context, collectionRoute, createSchema);
    if (document instanceof Response) {
      return document;
    }
    return http.reply(context, collectionRoute, 201, "completed", await createAssistant(pool, keyring, context.get("principal").organizationID, document));
  });
  app.get(collectionRoute, requireAccess(collectionRoute, "anyKey"), async (context) => {
    return http.reply(context, collectionRoute, 200, "completed", { assistants: await listAssistants(pool, keyring, context.get("principal")) });
  });
  app.get(itemRoute, requireAccess(itemRoute, "anyKey"), async (context) => {
    const assistant = await withAssistantID(context, (assistantID) => readAssistant(pool, keyring, context.get("principal"), assistantID));
    if (!assistant) {
      return http.fail(context, itemRoute, 404, "assistantNotFound");
    }
    return http.reply(context, itemRoute, 200, "completed", assistant);
  });
  app.put(itemRoute, requireAccess(itemRoute, "anyKey"), http.limitBody(itemRoute, maxDocumentBytes), async (context) => {
    const document = await http.readBody(context, itemRoute, replaceSchema);
    if (document instanceof Response) {
      return document;
    }
    const assistant = await withAssistantID(context, (assistantID) => replaceAssistant(pool, keyring, context.get("principal"), assistantID, document));
    if (!assistant) {
      return http.fail(context, itemRoute, 404, "assistantNotFound");
    }
    return http.reply(context, itemRoute, 200, "completed", assistant);
  });
  app.delete(itemRoute, requireAccess(itemRoute, "anyKey"), async (context) => {
    const deleted = await withAssistantID(context, (assistantID) => deleteAssistant(pool, context.get("principal"), assistantID));
    if (!deleted) {
      return http.fail(context, itemRoute, 404, "assistantNotFound");
    }
    return http.noContent(context, itemRoute);
  });
}
