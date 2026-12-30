import { browserKeyHeader, verifyProof } from "@usewisp/embed-protocol/browserKey";
import { fromB64u, toB64u } from "@usewisp/embed-protocol/channelBytes";
import { channelIDBytes } from "@usewisp/embed-protocol/channelConstants";
import { tokenExpired } from "@usewisp/embed-protocol/sessionToken";
import type { MiddlewareHandler } from "hono";
import { readPublicAssistant } from "./assistants.js";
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

function bearerToken(context: AppContext): string {
  const [scheme, presented = "", ...rest] = (context.req.header("authorization") ?? "").split(" ");
  if (scheme?.toLowerCase() !== "bearer" || rest.length > 0) {
    return "";
  }
  return presented;
}

export function channelOf(context: AppContext): Uint8Array | undefined {
  const channelID = fromB64u(context.env?.channelID ?? "");
  if (channelID?.length !== channelIDBytes) {
    return undefined;
  }
  return channelID;
}

const maxProvenProofs = 4096;
const provenProofs = new Map<string, string>();

/*
 * A Browser Key's token is honoured only on a request that proves that key
 * for the channel it came on and for the token's Assistant. The proof needs
 * no database, so it is checked before the Assistant is read. The SDK sends
 * the same proof on every request of a channel, so the keys of the 4096
 * proofs used last are kept by channel, Assistant and proof: a request still
 * carries its proof, and a new channel verifies its own.
 */
async function provesBrowserKey(context: AppContext, claims: SessionTokenClaims): Promise<boolean> {
  if (claims.browserKey === undefined) {
    return true;
  }
  const channelID = channelOf(context);
  const header = context.req.header(browserKeyHeader);
  if (!channelID || header === undefined) {
    return false;
  }
  const cacheKey = `${toB64u(channelID)}|${claims.assistantID}|${header}`;
  let proven = provenProofs.get(cacheKey);
  if (proven !== undefined) {
    provenProofs.delete(cacheKey);
    provenProofs.set(cacheKey, proven);
  } else {
    const key = await verifyProof(header, "request", channelID, claims.assistantID);
    if (key === undefined) {
      return false;
    }
    proven = toB64u(key);
    if (provenProofs.size >= maxProvenProofs) {
      provenProofs.delete(provenProofs.keys().next().value ?? "");
    }
    provenProofs.set(cacheKey, proven);
  }
  return proven === claims.browserKey;
}

/*
 * Admits a browser request with a Session Token. The token, and the proof of
 * a Browser Key's token, are checked first, without the database; only an
 * authentic token for this path's Assistant loads the Assistant, which takes
 * a Browser Key's token only in noBackend mode and any other token only in
 * endUser mode, and whose allowed origins then decide on the origin the
 * channel passed in from the outer request. A token without a usage group is
 * answered tokenExpired once its Organization requires one, even if it was
 * minted before, so that the browser SDK asks the backend for a new token;
 * a Browser Key's token carries none and needs none. The same read gives the
 * Organization's approval: a Browser Key's token is answered
 * organizationPendingApproval once the Organization is not approved, and
 * publicAccessOff once the Assistant's public access is suspended, unless
 * whileSuspended admits the route: a read, a cleanup or the capabilities,
 * which start no paid work. A backend's token does not depend on the
 * approval, and a Turn already admitted runs on.
 */
export function requireSessionToken(http: Http, dependencies: { pool: Queryable; sessionTokenKey: Buffer; keyring: Keyring }, whileSuspended: "refuse" | "admit" = "refuse"): MiddlewareHandler<Environment> {
  return async (context, next) => {
    const verification = verifySessionToken(dependencies.sessionTokenKey, bearerToken(context), Math.floor(Date.now() / 1000));
    if (verification.state === "invalid" || verification.claims.assistantID !== parseUUID(context.req.param("assistantID") ?? "")) {
      return http.fail(context, 401, "unauthenticated");
    }
    if (verification.state === "stale") {
      return http.fail(context, 401, tokenExpired);
    }
    const { claims } = verification;
    if (!(await provesBrowserKey(context, claims))) {
      return http.fail(context, 401, "unauthenticated");
    }
    const found = await readPublicAssistant(dependencies.pool, dependencies.keyring, claims.assistantID);
    if (found?.organizationID !== claims.organizationID) {
      return http.fail(context, 404, "assistantNotFound");
    }
    const { assistant } = found;
    const withBrowserKey = claims.browserKey !== undefined;
    if (withBrowserKey !== (assistant.document.access === "noBackend")) {
      return http.fail(context, 401, "unauthenticated");
    }
    if (claims.browserKey !== undefined) {
      if (!found.organizationApproved) {
        return http.fail(context, 403, "organizationPendingApproval");
      }
      if (assistant.document.publicAccess !== true && whileSuspended === "refuse") {
        return http.fail(context, 403, "publicAccessOff");
      }
    }
    const origin = context.req.header("origin");
    if (origin !== undefined && !assistant.document.allowedOrigins.includes(origin)) {
      return http.fail(context, 403, "originNotAllowed");
    }
    if (verification.state === "expired") {
      return http.fail(context, 401, tokenExpired);
    }
    if (claims.browserKey === undefined && claims.usageGroupID === undefined && (await readUsageGroupPolicy(dependencies.pool, claims.organizationID)).required) {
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
 * token is answered tokenExpired so that the SDK asks for a new one. A
 * Browser Key's token needs the proof of its key on this channel, as on every
 * other request, so a copied token alone continues nothing.
 */
export async function sessionTokenScope(http: Http, context: AppContext, dependencies: { sessionTokenKey: Buffer; keyring: Keyring }): Promise<UsageScope | Response> {
  const verification = verifySessionToken(dependencies.sessionTokenKey, bearerToken(context), Math.floor(Date.now() / 1000));
  if (verification.state === "invalid" || verification.claims.assistantID !== parseUUID(context.req.param("assistantID") ?? "")) {
    return http.fail(context, 401, "unauthenticated");
  }
  if (!(await provesBrowserKey(context, verification.claims))) {
    return http.fail(context, 401, "unauthenticated");
  }
  if (verification.state !== "valid") {
    return http.fail(context, 401, tokenExpired);
  }
  return usageScope(dependencies.keyring, verification.claims);
}
