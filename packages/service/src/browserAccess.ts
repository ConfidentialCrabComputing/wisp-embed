import { tokenExpired } from "@wisp-embed/protocol/sessionToken";
import type { Context, MiddlewareHandler } from "hono";
import type { AssistantDocument } from "./assistantDocument.js";
import { findDocument, readAssistant } from "./assistants.js";
import type { StoredAssistant } from "./assistants.js";
import type { Queryable } from "./database.js";
import { conversationScope } from "./entryCodec.js";
import type { ConversationScope } from "./entryCodec.js";
import { parseUUID } from "./fieldSchemas.js";
import type { AppContext, Environment, Http } from "./http.js";
import type { Keyring } from "./rootKey.js";
import { verifySessionToken } from "./sessionTokens.js";
import type { SessionTokenClaims } from "./sessionTokens.js";

export interface Admission {
  claims: SessionTokenClaims;
  assistant: StoredAssistant;
  scope: ConversationScope;
}

const allowedRequestHeaders = ["authorization", "content-type"];
const preflightVary = "Origin, Access-Control-Request-Method, Access-Control-Request-Headers";

function allowOrigin(response: Response, origin: string | undefined): Response {
  if (origin !== undefined) {
    response.headers.set("access-control-allow-origin", origin);
  }
  return response;
}

export const varyOnOrigin: MiddlewareHandler<Environment> = async (context, next) => {
  await next();
  context.res.headers.append("vary", "Origin");
};

function presentedToken(context: AppContext): string {
  const [scheme, presented = "", ...rest] = (context.req.header("authorization") ?? "").split(" ");
  if (scheme?.toLowerCase() !== "bearer" || rest.length > 0) {
    return "";
  }
  return presented;
}

export function preflight(http: Http, dependencies: { pool: Queryable; keyring: Keyring }, route: string, methods: string[]) {
  const preflightRoute = `${route} (preflight)`;
  return async (context: Context<Environment>) => {
    const origin = context.req.header("origin");
    const requestedHeaders = (context.req.header("access-control-request-headers") ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name.length > 0);
    const assistantID = parseUUID(context.req.param("assistantID") ?? "");
    let document: AssistantDocument | undefined;
    if (assistantID && origin !== undefined) {
      document = await findDocument(dependencies.pool, dependencies.keyring, assistantID);
    }
    const allowed =
      origin !== undefined &&
      document?.allowedOrigins.includes(origin) === true &&
      methods.includes(context.req.header("access-control-request-method") ?? "") &&
      requestedHeaders.every((name) => allowedRequestHeaders.includes(name));
    if (!allowed) {
      http.record(context, preflightRoute, 403, "preflightRefused");
      return context.body(null, 403, { vary: preflightVary });
    }
    http.record(context, preflightRoute, 204, "completed");
    return context.body(null, 204, {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": methods.join(", "),
      "access-control-allow-headers": allowedRequestHeaders.join(", "),
      "access-control-max-age": "600",
      vary: preflightVary,
    });
  };
}

/*
 * Admits a browser request with a Session Token. The token is checked first,
 * without the database; only an authentic token for this path's Assistant
 * loads the Assistant, whose allowed origins then decide. From there every
 * response, errors and the event stream included, carries the CORS headers
 * an allowed origin needs, so the SDK can read a tokenExpired answer.
 */
export function requireSessionToken(http: Http, dependencies: { pool: Queryable; sessionTokenKey: Buffer; keyring: Keyring }, route: string): MiddlewareHandler<Environment> {
  return async (context, next) => {
    const verification = verifySessionToken(dependencies.sessionTokenKey, presentedToken(context), Math.floor(Date.now() / 1000));
    if (verification.state === "invalid" || verification.claims.assistantID !== parseUUID(context.req.param("assistantID") ?? "")) {
      return http.fail(context, route, 401, "unauthenticated");
    }
    if (verification.state === "stale") {
      return http.fail(context, route, 401, tokenExpired);
    }
    const { claims } = verification;
    const assistant = await readAssistant(dependencies.pool, dependencies.keyring, { organizationID: claims.organizationID, assistantIDs: null }, claims.assistantID);
    if (!assistant) {
      return http.fail(context, route, 404, "assistantNotFound");
    }
    const origin = context.req.header("origin");
    if (origin !== undefined && !assistant.document.allowedOrigins.includes(origin)) {
      return http.fail(context, route, 403, "originNotAllowed");
    }
    if (verification.state === "expired") {
      return allowOrigin(http.fail(context, route, 401, tokenExpired), origin);
    }
    context.set("admission", { claims, assistant, scope: conversationScope(dependencies.keyring, claims) });
    await next();
    allowOrigin(context.res, origin);
  };
}
