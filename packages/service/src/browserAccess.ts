import { tokenExpired } from "@usewisp/embed-protocol/sessionToken";
import type { MiddlewareHandler } from "hono";
import { readAssistant } from "./assistants.js";
import type { StoredAssistant } from "./assistants.js";
import type { Queryable } from "./database.js";
import { parseUUID } from "./fieldSchemas.js";
import type { AppContext, Environment, Http } from "./http.js";
import type { Keyring } from "./rootKey.js";
import { verifySessionToken } from "./sessionTokens.js";
import type { SessionTokenClaims } from "./sessionTokens.js";
import { readUsageGroupPolicy } from "./usageGroupLimits.js";
import { usageScope } from "./usageLedger.js";
import type { UsageScope } from "./usageLedger.js";

export interface Admission {
  claims: SessionTokenClaims;
  assistant: StoredAssistant;
  scope: UsageScope;
}

function presentedToken(context: AppContext): string {
  const [scheme, presented = "", ...rest] = (context.req.header("authorization") ?? "").split(" ");
  if (scheme?.toLowerCase() !== "bearer" || rest.length > 0) {
    return "";
  }
  return presented;
}

/*
 * Admits a browser request with a Session Token. The token is checked first,
 * without the database; only an authentic token for this path's Assistant
 * loads the Assistant, whose allowed origins then decide on the origin the
 * channel passed in from the outer request. A token without a usage group is
 * answered tokenExpired once its Organization requires one, even if it was
 * minted before, so that the browser SDK asks the backend for a new token.
 */
export function requireSessionToken(http: Http, dependencies: { pool: Queryable; sessionTokenKey: Buffer; keyring: Keyring }): MiddlewareHandler<Environment> {
  return async (context, next) => {
    const verification = verifySessionToken(dependencies.sessionTokenKey, presentedToken(context), Math.floor(Date.now() / 1000));
    if (verification.state === "invalid" || verification.claims.assistantID !== parseUUID(context.req.param("assistantID") ?? "")) {
      return http.fail(context, 401, "unauthenticated");
    }
    if (verification.state === "stale") {
      return http.fail(context, 401, tokenExpired);
    }
    const { claims } = verification;
    const assistant = await readAssistant(dependencies.pool, dependencies.keyring, { organizationID: claims.organizationID, assistantIDs: null }, claims.assistantID);
    if (!assistant) {
      return http.fail(context, 404, "assistantNotFound");
    }
    const origin = context.req.header("origin");
    if (origin !== undefined && !assistant.document.allowedOrigins.includes(origin)) {
      return http.fail(context, 403, "originNotAllowed");
    }
    if (verification.state === "expired") {
      return http.fail(context, 401, tokenExpired);
    }
    if (claims.usageGroupID === undefined && (await readUsageGroupPolicy(dependencies.pool, claims.organizationID)).required) {
      return http.fail(context, 401, tokenExpired);
    }
    context.set("admission", { claims, assistant, scope: usageScope(dependencies.keyring, claims) });
    await next();
  };
}

/*
 * Admits a request that continues a realtime dictation from its Session Token
 * alone, without the database: the dictation it names was admitted in full
 * at its start, and the caller checks that the token's End User owns it and
 * that the origin is one the Assistant allowed then. An expired or stale
 * token is answered tokenExpired so that the SDK asks for a new one.
 */
export function sessionTokenScope(http: Http, context: AppContext, dependencies: { sessionTokenKey: Buffer; keyring: Keyring }): UsageScope | Response {
  const verification = verifySessionToken(dependencies.sessionTokenKey, presentedToken(context), Math.floor(Date.now() / 1000));
  if (verification.state === "invalid" || verification.claims.assistantID !== parseUUID(context.req.param("assistantID") ?? "")) {
    return http.fail(context, 401, "unauthenticated");
  }
  if (verification.state !== "valid") {
    return http.fail(context, 401, tokenExpired);
  }
  return usageScope(dependencies.keyring, verification.claims);
}
