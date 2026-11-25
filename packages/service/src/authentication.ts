import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { authenticate, recordUse } from "./apiKeys.js";
import type { Principal } from "./apiKeys.js";
import { authenticateMember } from "./memberTokens.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import type { Queryable } from "./database.js";
import type { Environment, Http } from "./http.js";

export const operatorTokenHeader = "x-wisp-operator-token";

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function requireOperator(http: Http, operatorToken: string | undefined): MiddlewareHandler<Environment> {
  return async (context, next) => {
    const presented = context.req.header(operatorTokenHeader);
    if (operatorToken === undefined || presented === undefined || !timingSafeEqual(digest(presented), digest(operatorToken))) {
      return http.fail(context, 401, "unauthenticated");
    }
    await next();
  };
}

export type KeyAccess = "anyKey" | "fullAccess";
export type CredentialAcceptance = "apiKeyOrMember" | "apiKeyOnly";

export function requireCredential(
  http: Http,
  db: Queryable,
  verifierKey: Buffer,
  memberAuth: MemberAuthSettings | undefined,
  access: KeyAccess,
  accepts: CredentialAcceptance,
): MiddlewareHandler<Environment> {
  return async (context, next) => {
    const [scheme, presented, ...rest] = (context.req.header("authorization") ?? "").split(" ");
    let principal: Principal | undefined;
    if (scheme?.toLowerCase() === "bearer" && presented && rest.length === 0) {
      principal = await authenticate(db, verifierKey, presented);
      if (!principal) {
        const member = await authenticateMember(db, memberAuth, presented, context.req.header("origin"));
        if (member === "unavailable") {
          return http.fail(context, 503, "memberAuthUnavailable");
        }
        principal = member;
      }
    }
    if (!principal) {
      return http.fail(context, 401, "unauthenticated");
    }
    if ((accepts === "apiKeyOnly" && principal.credential !== "apiKey") || (access === "fullAccess" && principal.credential === "apiKey" && principal.assistantIDs !== null)) {
      return http.fail(context, 403, "forbidden");
    }
    if (principal.credential === "apiKey" && !(await recordUse(db, principal))) {
      return http.fail(context, 401, "unauthenticated");
    }
    context.set("principal", principal);
    await next();
  };
}
