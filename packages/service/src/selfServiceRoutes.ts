import { activationPath, activationRequestSchema, keyTakeoverPath, keyTakeoverRequestSchema, limitRequestPath, selfServicePath } from "@usewisp/embed-protocol/selfService";
import type { Hono } from "hono";
import type pg from "pg";
import { bearerOf, requireCredential } from "./authentication.js";
import { signedRefusal } from "./enrollmentRoutes.js";
import { createHandshakeGate } from "./handshakeGate.js";
import type { Environment, Http } from "./http.js";
import { verifyConsoleToken } from "./memberTokens.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import type { OrganizationRequestAttempts } from "./organizationRequests.js";
import type { PasskeySettings } from "./passkeyStore.js";
import type { Keyring } from "./rootKey.js";
import { activateSelfService, requestHigherLimit, takeKeys } from "./selfService.js";
import type { ActivationRefusal } from "./selfService.js";
import { enrollmentPublicKeyField, isSignedRefusal } from "./signedRequests.js";

const statuses: Record<ActivationRefusal, 409 | 429> = {
  passkeyNeeded: 409,
  organizationAlreadyApproved: 409,
  clerkOrganizationAlreadyLinked: 409,
  tooManySelfServiceOrganizations: 429,
  selfServiceBusy: 429,
};

/*
 * The routes of Organizations that start without an Operator. They exist
 * only where a monthly token limit for them is set, together with Member
 * sign-in and passkeys. Taking one's own keys stays possible when the
 * setting is removed later.
 */
export function registerSelfServiceRoutes(
  app: Hono<Environment>,
  http: Http,
  dependencies: {
    pool: pg.Pool;
    verifierKey: Buffer;
    keyring: Keyring;
    enrollmentBindingKey: Buffer;
    passkeys: PasskeySettings | undefined;
    memberAuth: MemberAuthSettings | undefined;
    organizationRequestAttempts: OrganizationRequestAttempts;
    selfServiceMonthlyTokens?: number;
  },
): void {
  const { pool, memberAuth, passkeys, selfServiceMonthlyTokens } = dependencies;
  const attempts = createHandshakeGate({ ...dependencies.organizationRequestAttempts, now: Date.now });

  app.get(selfServicePath, (context) => {
    if (selfServiceMonthlyTokens === undefined) {
      return http.fail(context, 404, "selfServiceOff");
    }
    return http.reply(context, 200, { monthlyTokenLimit: selfServiceMonthlyTokens });
  });

  app.post(activationPath, http.limitBody(), async (context) => {
    const request = await http.readBody(context, activationRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    if (selfServiceMonthlyTokens === undefined || !memberAuth || !passkeys) {
      return http.fail(context, 404, "selfServiceOff");
    }
    const person = await verifyConsoleToken(memberAuth, bearerOf(context) ?? "", context.req.header("origin"));
    if (person === "unavailable") {
      return http.fail(context, 503, "memberAuthUnavailable");
    }
    if (person?.clerkOrganizationID !== request.clerkOrganizationID || person.userID !== request.memberUserID) {
      return http.fail(context, 401, "unauthenticated");
    }
    if (person.clerkOrganizationID === memberAuth.operatorOrganizationID) {
      return http.fail(context, 409, "operatorOrganization");
    }
    const admitted = attempts.admit();
    if ("retryAfter" in admitted) {
      return http.fail(context, 429, "selfServiceBusy");
    }
    try {
      const outcome = await activateSelfService(pool, dependencies, memberAuth, selfServiceMonthlyTokens, request);
      if (isSignedRefusal(outcome)) {
        return signedRefusal(http, context, outcome);
      }
      if (typeof outcome === "string") {
        return http.fail(context, statuses[outcome], outcome);
      }
      return http.reply(context, 200, outcome);
    } finally {
      admitted.release();
    }
  });

  app.post(keyTakeoverPath, http.limitBody(), async (context) => {
    const request = await http.readBody(context, keyTakeoverRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    const keys = [request.enrollmentPublicKey, request.recoveryPublicKey];
    if (keys.some((key) => !enrollmentPublicKeyField.safeParse(key).success) || new Set(keys).size !== keys.length) {
      return http.invalid(context, [{ path: "enrollmentPublicKey", message: "Must be two different Ed25519 public keys" }]);
    }
    const outcome = await takeKeys(pool, dependencies, request);
    if (isSignedRefusal(outcome)) {
      return signedRefusal(http, context, outcome);
    }
    if (outcome !== "taken") {
      return http.fail(context, 409, outcome);
    }
    return http.noContent(context);
  });

  app.post(limitRequestPath, requireCredential(http, pool, dependencies.verifierKey, memberAuth, "fullAccess", "memberOnly"), async (context) => {
    if (!(await requestHigherLimit(pool, context.get("principal").organizationID))) {
      return http.fail(context, 409, "limitSetByWisp");
    }
    return http.noContent(context);
  });
}
