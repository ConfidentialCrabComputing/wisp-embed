import { enrollmentPath, enrollmentPublicKeyPath, enrollmentRequestSchema } from "@usewisp/embed-protocol/enrollment";
import type { Hono } from "hono";
import type pg from "pg";
import { z } from "zod";
import { requireCredential } from "./authentication.js";
import { enroll, enrollmentPublicKeyField, replaceEnrollmentPublicKey } from "./enrollment.js";
import type { Environment, Http } from "./http.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import type { Keyring } from "./rootKey.js";

const rotationSchema = z.strictObject({
  enrollmentPublicKey: enrollmentPublicKeyField,
  revokeOtherKeys: z.boolean().default(false),
});

export function registerEnrollmentRoutes(
  app: Hono<Environment>,
  http: Http,
  dependencies: {
    pool: pg.Pool;
    verifierKey: Buffer;
    keyring: Keyring;
    enrollmentBindingKey: Buffer;
    memberAuth: MemberAuthSettings | undefined;
  },
): void {
  const { pool, verifierKey, enrollmentBindingKey } = dependencies;
  app.post(enrollmentPath, http.limitBody(), async (context) => {
    const request = await http.readBody(context, enrollmentRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    const enrolled = await enroll(pool, dependencies, request);
    if (enrolled === "unauthenticated") {
      return http.fail(context, 401, enrolled);
    }
    if (enrolled === "enrollmentReplayed") {
      return http.fail(context, 409, enrolled);
    }
    return http.reply(context, 201, enrolled);
  });
  app.put(enrollmentPublicKeyPath, requireCredential(http, pool, verifierKey, dependencies.memberAuth, "fullAccess", "apiKeyOnly"), http.limitBody(), async (context) => {
    const request = await http.readBody(context, rotationSchema);
    if (request instanceof Response) {
      return request;
    }
    const principal = context.get("principal");
    if (principal.credential !== "apiKey") {
      return http.fail(context, 403, "forbidden");
    }
    const rotation = await replaceEnrollmentPublicKey(pool, enrollmentBindingKey, {
      organizationID: principal.organizationID,
      callerKeyID: principal.keyID,
      publicKey: request.enrollmentPublicKey,
      revokeOtherKeys: request.revokeOtherKeys,
    });
    if (rotation === "unauthenticated") {
      return http.fail(context, 401, rotation);
    }
    return http.noContent(context);
  });
}
