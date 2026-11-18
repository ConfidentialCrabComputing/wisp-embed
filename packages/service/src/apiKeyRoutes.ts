import type { Hono } from "hono";
import type pg from "pg";
import { z } from "zod";
import { createAPIKey, isKeyID, listAPIKeys, revokeAPIKey } from "./apiKeys.js";
import type { Revocation } from "./apiKeys.js";
import { allInOrganization } from "./assistants.js";
import { requireKey } from "./authentication.js";
import { isUnique, nameSchema, uuidSchema } from "./fieldSchemas.js";
import type { Environment, Http } from "./http.js";
import type { Keyring } from "./rootKey.js";

const collectionRoute = "/v1/api-keys";
const itemRoute = "/v1/api-keys/:keyID";

const createSchema = z.strictObject({
  name: nameSchema,
  assistantIDs: z
    .array(uuidSchema)
    .min(1)
    .max(100)
    .refine(isUnique, { message: "An Assistant is listed twice" })
    .nullable()
    .default(null),
});

export function registerAPIKeyRoutes(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; verifierKey: Buffer; keyring: Keyring }): void {
  const { pool, verifierKey, keyring } = dependencies;
  const requireFullAccess = (route: string) => requireKey(http, pool, verifierKey, route, "fullAccess");
  app.post(collectionRoute, requireFullAccess(collectionRoute), http.limitBody(collectionRoute), async (context) => {
    const request = await http.readBody(context, collectionRoute, createSchema);
    if (request instanceof Response) {
      return request;
    }
    const organizationID = context.get("principal").organizationID;
    if (request.assistantIDs && !(await allInOrganization(pool, organizationID, request.assistantIDs))) {
      return http.invalid(context, collectionRoute, [{ path: "assistantIDs", message: "An Assistant is not in this Organization" }]);
    }
    return http.reply(context, collectionRoute, 201, "completed", await createAPIKey(pool, dependencies, { organizationID, ...request }));
  });
  app.get(collectionRoute, requireFullAccess(collectionRoute), async (context) => {
    return http.reply(context, collectionRoute, 200, "completed", { apiKeys: await listAPIKeys(pool, keyring, context.get("principal").organizationID) });
  });
  app.delete(itemRoute, requireFullAccess(itemRoute), async (context) => {
    const keyID = context.req.param("keyID");
    let revocation: Revocation = "apiKeyNotFound";
    if (isKeyID(keyID)) {
      revocation = await revokeAPIKey(pool, context.get("principal").organizationID, keyID);
    }
    if (revocation === "apiKeyNotFound") {
      return http.fail(context, itemRoute, 404, revocation);
    }
    if (revocation === "lastFullAccessKey") {
      return http.fail(context, itemRoute, 409, revocation);
    }
    return http.noContent(context, itemRoute);
  });
}
