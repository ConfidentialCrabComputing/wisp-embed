import { installationsPath } from "@usewisp/embed-protocol/installation";
import type { PublicInstallation } from "@usewisp/embed-protocol/installation";
import type { Hono, MiddlewareHandler } from "hono";
import type pg from "pg";
import { z } from "zod";
import { isCanonicalOrigin } from "./assistantDocument.js";
import { readAppearance } from "./appearances.js";
import { readAssistant, readPublicAssistant } from "./assistants.js";
import { requireCredential } from "./authentication.js";
import type { KeyAccess } from "./authentication.js";
import { parseUUID, uuidSchema } from "./fieldSchemas.js";
import type { AppContext, Environment, Http } from "./http.js";
import { readMadeBy } from "./houseStyles.js";
import { createInstallation, deleteInstallation, listInstallations, readPanelInstallation, setInstallationActive } from "./installations.js";
import { createIssuanceGate } from "./issuanceGate.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import type { Keyring } from "./rootKey.js";

const itemRoute = `${installationsPath}/:installationID`;
const publicRoute = "/v1/public-installations/:installationID";
const publicReads = { perSecond: 50, burst: 200 };
const bodyBytes = 4 * 1024;
const createSchema = z.strictObject({
  assistantID: uuidSchema,
  siteOrigin: z.string().refine(isCanonicalOrigin, { message: "Write the site exactly as https://host[:port], or http://localhost[:port]" }),
});
const activeSchema = z.strictObject({ active: z.boolean() });

/*
 * The routes of installations: a Member or an API key creates, disables and
 * deletes them; the panel host reads an active one of an Assistant with a
 * published appearance and public access on, without a credential, which carries only what the
 * panel shows, its Assistant and the one site that may frame it.
 */
export function registerInstallationRoutes(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; verifierKey: Buffer; keyring: Keyring; memberAuth: MemberAuthSettings | undefined; panelBase?: string }): void {
  const { pool, keyring, panelBase } = dependencies;
  if (panelBase === undefined) {
    return;
  }
  const requireAccess = (access: KeyAccess): MiddlewareHandler<Environment> => requireCredential(http, pool, dependencies.verifierKey, dependencies.memberAuth, access, "apiKeyOrMember");
  const publicGate = createIssuanceGate(publicReads);
  const missing = (context: AppContext) => http.fail(context, 404, "installationNotFound");

  app.get(installationsPath, requireAccess("anyKey"), async (context) => http.reply(context, 200, { panelBase, installations: await listInstallations(pool, keyring, context.get("principal")) }));
  app.post(installationsPath, requireAccess("anyKey"), http.limitBody(bodyBytes), async (context) => {
    const body = await http.readBody(context, createSchema);
    if (body instanceof Response) {
      return body;
    }
    const principal = context.get("principal");
    const assistant = await readAssistant(pool, keyring, principal, body.assistantID);
    if (!assistant) {
      return http.fail(context, 404, "assistantNotFound");
    }
    if (assistant.document.access !== "noBackend") {
      return http.fail(context, 409, "installationNeedsNoBackend");
    }
    if (!assistant.document.allowedOrigins.includes(body.siteOrigin)) {
      return http.fail(context, 409, "siteNotAllowed");
    }
    const created = await createInstallation(pool, keyring, panelBase, principal.organizationID, body);
    if (created === "panelOriginsUsedUp") {
      return http.fail(context, 409, "panelOriginsUsedUp");
    }
    return http.reply(context, 201, created);
  });
  app.put(`${itemRoute}/active`, requireAccess("anyKey"), http.limitBody(bodyBytes), async (context) => {
    const body = await http.readBody(context, activeSchema);
    if (body instanceof Response) {
      return body;
    }
    const installationID = parseUUID(context.req.param("installationID"));
    const written = installationID && (await setInstallationActive(pool, keyring, context.get("principal"), installationID, body.active));
    if (!written) {
      return missing(context);
    }
    return http.reply(context, 200, written);
  });
  app.delete(itemRoute, requireAccess("anyKey"), async (context) => {
    const installationID = parseUUID(context.req.param("installationID"));
    if (!installationID || !(await deleteInstallation(pool, context.get("principal"), installationID))) {
      return missing(context);
    }
    return http.noContent(context);
  });
  app.get(publicRoute, async (context) => {
    const refusal = publicGate.admit("route");
    if (refusal) {
      context.header("retry-after", refusal.retryAfter);
      return http.fail(context, 429, "sessionTokensBusy");
    }
    const installationID = parseUUID(context.req.param("installationID"));
    const stored = installationID && (await readPanelInstallation(pool, keyring, { installationID }));
    const appearance = stored && (await readAppearance(pool, keyring, stored));
    if (!stored || !stored.active || !appearance || !appearance.published) {
      return missing(context);
    }
    const found = await readPublicAssistant(pool, keyring, stored.assistantID);
    if (!found?.organizationApproved || found.assistant.document.publicAccess !== true || !found.assistant.document.allowedOrigins.includes(stored.siteOrigin)) {
      return missing(context);
    }
    const shown: PublicInstallation = {
      installationID: stored.installationID,
      assistantID: stored.assistantID,
      siteOrigin: stored.siteOrigin,
      panelOrigin: stored.panelOrigin,
      version: appearance.published.version,
      presentation: appearance.published.presentation,
      madeBy: await readMadeBy(pool, keyring, stored.organizationID),
    };
    return http.reply(context, 200, shown);
  });
}
