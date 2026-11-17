import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { authenticate, recordUse } from "./apiKeys.js";
import type { Principal } from "./apiKeys.js";
import type { Queryable } from "./database.js";
import type { Environment, Http } from "./http.js";

export const operatorTokenHeader = "x-wisp-operator-token";

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function requireOperator(http: Http, operatorToken: string | undefined, route: string): MiddlewareHandler<Environment> {
  return async (context, next) => {
    const presented = context.req.header(operatorTokenHeader);
    if (operatorToken === undefined || presented === undefined || !timingSafeEqual(digest(presented), digest(operatorToken))) {
      return http.fail(context, route, 401, "unauthenticated");
    }
    await next();
  };
}

export type KeyAccess = "anyKey" | "fullAccess";

export function requireKey(http: Http, db: Queryable, verifierKey: Buffer, route: string, access: KeyAccess): MiddlewareHandler<Environment> {
  return async (context, next) => {
    const [scheme, presented, ...rest] = (context.req.header("authorization") ?? "").split(" ");
    let principal: Principal | undefined;
    if (scheme?.toLowerCase() === "bearer" && presented && rest.length === 0) {
      principal = await authenticate(db, verifierKey, presented);
    }
    if (!principal) {
      return http.fail(context, route, 401, "unauthenticated");
    }
    if (access === "fullAccess" && principal.assistantIDs !== null) {
      return http.fail(context, route, 403, "forbidden");
    }
    if (!(await recordUse(db, principal))) {
      return http.fail(context, route, 401, "unauthenticated");
    }
    context.set("principal", principal);
    await next();
  };
}
