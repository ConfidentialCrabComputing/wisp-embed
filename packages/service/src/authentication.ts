import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { authenticate, recordUse } from "./apiKeys.js";
import type { Principal } from "./apiKeys.js";
import { authenticateMember, verifyConsoleToken } from "./memberTokens.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import type { Queryable } from "./database.js";
import type { AppContext, Environment, Http } from "./http.js";
import type { OperatorAction, OperatorLogSink } from "./log.js";

export const operatorTokenHeader = "x-wisp-operator-token";

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export interface OperatorAuth {
  operatorToken: string | undefined;
  memberAuth: MemberAuthSettings | undefined;
  log: OperatorLogSink;
}

export function bearerOf(context: AppContext): string | undefined {
  const [scheme, presented, ...rest] = (context.req.header("authorization") ?? "").split(" ");
  if (scheme?.toLowerCase() === "bearer" && presented && rest.length === 0) {
    return presented;
  }
  return undefined;
}

async function operatorActor(context: AppContext, auth: OperatorAuth): Promise<string | "unavailable" | undefined> {
  const presented = context.req.header(operatorTokenHeader);
  if (presented !== undefined) {
    if (auth.operatorToken !== undefined && timingSafeEqual(digest(presented), digest(auth.operatorToken))) {
      return "operatorToken";
    }
    return undefined;
  }
  const bearer = bearerOf(context);
  if (!bearer || !auth.memberAuth?.operatorOrganizationID) {
    return undefined;
  }
  const identity = await verifyConsoleToken(auth.memberAuth, bearer, context.req.header("origin"));
  if (identity === "unavailable") {
    return identity;
  }
  if (identity?.clerkOrganizationID !== auth.memberAuth.operatorOrganizationID) {
    return undefined;
  }
  return identity.userID;
}

/*
 * Admits the Operator by the static operator token, or by a Console token of
 * the Operators' Clerk Organization. Every admitted request is logged with
 * its action and actor ("operatorToken" or the Clerk user ID), never with
 * its path, which stays inside the channel.
 */
export function requireOperator(http: Http, auth: OperatorAuth, action: OperatorAction): MiddlewareHandler<Environment> {
  return async (context, next) => {
    const actor = await operatorActor(context, auth);
    if (actor === "unavailable") {
      return http.fail(context, 503, "memberAuthUnavailable");
    }
    if (!actor) {
      return http.fail(context, 401, "unauthenticated");
    }
    await next();
    auth.log({ route: "operator", action, actor, status: context.res.status });
  };
}

export type KeyAccess = "anyKey" | "fullAccess";
export type CredentialAcceptance = "apiKeyOrMember" | "apiKeyOnly" | "memberOnly";

export function requireCredential(
  http: Http,
  db: Queryable,
  verifierKey: Buffer,
  memberAuth: MemberAuthSettings | undefined,
  access: KeyAccess,
  accepts: CredentialAcceptance,
): MiddlewareHandler<Environment> {
  return async (context, next) => {
    const presented = bearerOf(context);
    let principal: Principal | undefined;
    if (presented) {
      const key = await authenticate(db, verifierKey, presented);
      if (key === "organizationPendingApproval") {
        return http.fail(context, 403, key);
      }
      principal = key;
      if (!principal) {
        const member = await authenticateMember(db, memberAuth, presented, context.req.header("origin"));
        if (member === "unavailable") {
          return http.fail(context, 503, "memberAuthUnavailable");
        }
        if (member === "clerkOrganizationNotLinked" || member === "organizationPendingApproval" || member === "memberPendingApproval") {
          return http.fail(context, 403, member);
        }
        principal = member;
      }
    }
    if (!principal) {
      return http.fail(context, 401, "unauthenticated");
    }
    if ((accepts === "apiKeyOnly" && principal.credential !== "apiKey") || (accepts === "memberOnly" && principal.credential !== "member") || (access === "fullAccess" && principal.credential === "apiKey" && principal.assistantIDs !== null)) {
      return http.fail(context, 403, "forbidden");
    }
    if (principal.credential === "apiKey" && !(await recordUse(db, principal))) {
      return http.fail(context, 401, "unauthenticated");
    }
    context.set("principal", principal);
    await next();
  };
}
