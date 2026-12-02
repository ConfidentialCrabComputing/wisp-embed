import type { Hono } from "hono";
import type pg from "pg";
import { z } from "zod";
import { createAPIKeyFor, isKeyID, listAPIKeys, revokeAPIKey, setMemberKeyCreation } from "./apiKeys.js";
import type { EnrollmentKey, Revocation } from "./apiKeys.js";
import { allInOrganization } from "./assistants.js";
import { requireCredential } from "./authentication.js";
import { enrollmentBinding, enrollmentPublicKeyField } from "./enrollment.js";
import { isUnique, nameSchema, uuidSchema } from "./fieldSchemas.js";
import type { Environment, Http } from "./http.js";
import type { Keyring } from "./rootKey.js";
import type { MemberAuthSettings } from "./memberTokens.js";

const collectionRoute = "/v1/api-keys";
const itemRoute = "/v1/api-keys/:keyID";
const memberKeyCreationRoute = "/v1/member-key-creation";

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

const memberKeyCreationSchema = z.strictObject({ enabled: z.boolean(), revokeOtherKeys: z.boolean().default(false), enrollmentPublicKey: enrollmentPublicKeyField.optional() });

export function registerAPIKeyRoutes(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; verifierKey: Buffer; keyring: Keyring; enrollmentBindingKey: Buffer; memberAuth: MemberAuthSettings | undefined }): void {
  const { pool, verifierKey, keyring } = dependencies;
  const requireMemberOrKey = requireCredential(http, pool, verifierKey, dependencies.memberAuth, "fullAccess", "apiKeyOrMember");
  app.post(collectionRoute, requireMemberOrKey, http.limitBody(), async (context) => {
    const request = await http.readBody(context, createSchema);
    if (request instanceof Response) {
      return request;
    }
    const principal = context.get("principal");
    const { organizationID } = principal;
    if (request.assistantIDs && !(await allInOrganization(pool, organizationID, request.assistantIDs))) {
      return http.invalid(context, [{ path: "assistantIDs", message: "An Assistant is not in this Organization" }]);
    }
    const created = await createAPIKeyFor(pool, dependencies, principal, { organizationID, ...request });
    if (created === "unauthenticated") {
      return http.fail(context, 401, created);
    }
    if (created === "memberKeyCreationDisabled") {
      return http.fail(context, 403, created);
    }
    return http.reply(context, 201, created);
  });
  app.put(memberKeyCreationRoute, requireCredential(http, pool, verifierKey, dependencies.memberAuth, "fullAccess", "apiKeyOnly"), http.limitBody(), async (context) => {
    const request = await http.readBody(context, memberKeyCreationSchema);
    if (request instanceof Response) {
      return request;
    }
    const principal = context.get("principal");
    if (principal.credential !== "apiKey") {
      return http.fail(context, 403, "forbidden");
    }
    const { enrollmentPublicKey, ...change } = request;
    let enrollmentKey: EnrollmentKey | undefined;
    if (enrollmentPublicKey) {
      enrollmentKey = { publicKey: enrollmentPublicKey, binding: enrollmentBinding(dependencies.enrollmentBindingKey, principal.organizationID, enrollmentPublicKey) };
    }
    if (!(await setMemberKeyCreation(pool, principal, { ...change, enrollmentKey }))) {
      return http.fail(context, 401, "unauthenticated");
    }
    return http.noContent(context);
  });
  app.get(collectionRoute, requireMemberOrKey, async (context) => {
    return http.reply(context, 200, { apiKeys: await listAPIKeys(pool, keyring, context.get("principal").organizationID) });
  });
  app.delete(itemRoute, requireMemberOrKey, async (context) => {
    const keyID = context.req.param("keyID");
    let revocation: Revocation = "apiKeyNotFound";
    if (isKeyID(keyID)) {
      revocation = await revokeAPIKey(pool, context.get("principal").organizationID, keyID);
    }
    if (revocation === "apiKeyNotFound") {
      return http.fail(context, 404, revocation);
    }
    if (revocation === "lastFullAccessKey") {
      return http.fail(context, 409, revocation);
    }
    return http.noContent(context);
  });
}
