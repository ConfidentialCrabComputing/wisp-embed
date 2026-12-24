import { maxAppearanceBytes, presentationSchema } from "@usewisp/embed-protocol/installation";
import type { Hono, MiddlewareHandler } from "hono";
import type pg from "pg";
import { z } from "zod";
import { nextPublished, readAppearanceOrDefault, writeAppearance } from "./appearances.js";
import { readAssistant } from "./assistants.js";
import { requireCredential } from "./authentication.js";
import { parseUUID } from "./fieldSchemas.js";
import type { AppContext, Environment, Http } from "./http.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import type { Keyring } from "./rootKey.js";

const route = "/v1/assistants/:assistantID/appearance";
const ifUpdatedAt = z.iso.datetime().nullable();
const draftSchema = z.strictObject({ ifUpdatedAt, draft: presentationSchema });
const publishSchema = z.strictObject({ ifUpdatedAt });

/*
 * The look of a public Assistant's panel, shared by all its installations.
 * A Member edits a draft; visitors see the published version. Both writes
 * are refused when another Member changed the appearance in between.
 */
export function registerAppearanceRoutes(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; verifierKey: Buffer; keyring: Keyring; memberAuth: MemberAuthSettings | undefined; panelBase?: string }): void {
  const { pool, keyring } = dependencies;
  if (dependencies.panelBase === undefined) {
    return;
  }
  const requireAccess: MiddlewareHandler<Environment> = requireCredential(http, pool, dependencies.verifierKey, dependencies.memberAuth, "anyKey", "apiKeyOrMember");
  const publicAssistant = async (context: AppContext) => {
    const assistantID = parseUUID(context.req.param("assistantID") ?? "");
    const assistant = assistantID && (await readAssistant(pool, keyring, context.get("principal"), assistantID));
    if (!assistant) {
      return http.fail(context, 404, "assistantNotFound");
    }
    if (assistant.document.access !== "noBackend") {
      return http.fail(context, 409, "installationNeedsNoBackend");
    }
    return { reference: { organizationID: context.get("principal").organizationID, assistantID: assistant.assistantID }, name: assistant.document.name };
  };
  app.get(route, requireAccess, async (context) => {
    const found = await publicAssistant(context);
    if (found instanceof Response) {
      return found;
    }
    return http.reply(context, 200, await readAppearanceOrDefault(pool, keyring, found.reference, found.name));
  });
  app.put(route, requireAccess, http.limitBody(maxAppearanceBytes), async (context) => {
    const body = await http.readBody(context, draftSchema);
    if (body instanceof Response) {
      return body;
    }
    const found = await publicAssistant(context);
    if (found instanceof Response) {
      return found;
    }
    const stored = await readAppearanceOrDefault(pool, keyring, found.reference, found.name);
    const written = await writeAppearance(pool, keyring, found.reference, { draft: body.draft, published: stored.published }, body.ifUpdatedAt);
    if (!written) {
      return http.fail(context, 409, "appearanceChanged");
    }
    return http.reply(context, 200, written);
  });
  app.post(`${route}/publish`, requireAccess, http.limitBody(1024), async (context) => {
    const body = await http.readBody(context, publishSchema);
    if (body instanceof Response) {
      return body;
    }
    const found = await publicAssistant(context);
    if (found instanceof Response) {
      return found;
    }
    const stored = await readAppearanceOrDefault(pool, keyring, found.reference, found.name);
    const written = await writeAppearance(pool, keyring, found.reference, { draft: stored.draft, published: nextPublished(stored) }, body.ifUpdatedAt);
    if (!written) {
      return http.fail(context, 409, "appearanceChanged");
    }
    return http.reply(context, 200, written);
  });
}
