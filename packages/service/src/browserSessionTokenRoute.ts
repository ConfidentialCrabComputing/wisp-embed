import { createHash } from "node:crypto";
import { browserEndUserID, browserKeyHeader, verifyProof } from "@usewisp/embed-protocol/browserKey";
import { toB64u } from "@usewisp/embed-protocol/channelBytes";
import type { Hono } from "hono";
import { z } from "zod";
import { readPublicAssistant } from "./assistants.js";
import type { Queryable } from "./database.js";
import { parseUUID } from "./fieldSchemas.js";
import type { AppContext, Environment, Http } from "./http.js";
import { channelOf } from "./browserAccess.js";
import { createIssuanceGate } from "./issuanceGate.js";
import type { BrowserTokenIssuance, IssuanceGate } from "./issuanceGate.js";
import type { Outcome } from "./log.js";
import { createRecentMap } from "./recentMap.js";
import type { Keyring } from "./rootKey.js";
import { sealSessionToken } from "./sessionTokens.js";

const route = "/v1/assistants/:assistantID/browser-session-tokens";
const bodyBytes = 1024;
const trackedRefusals = 10_000;
const refusalLifetimeMs = 60_000;

interface Refusal {
  status: 403 | 404 | 409;
  outcome: Outcome;
}

/*
 * Issues a Session Token to a Browser Key, through the channel and without
 * any credential, for an Assistant without a backend. The request proves the
 * key for this channel, this Assistant and the sessionToken purpose; the
 * End User ID is derived from the key, so the caller names no identity,
 * Prompt Variable or usage group. A bucket per channel and one for the whole
 * route refuse a request before its proof is verified or the database read;
 * each Assistant then issues from its own bucket, renewals included. A
 * request for an Assistant whose bucket is already empty is refused first,
 * so it spends no channel or route token and no verification. A refusal read
 * from the stored Assistant (missing, with a backend, Organization pending
 * approval, public access off, or this origin not allowed) is given again for
 * a minute before any of that, so callers that retry cannot spend the buckets
 * other Organizations share, and keep getting the same answer.
 */
export function registerBrowserSessionTokenRoute(app: Hono<Environment>, http: Http, dependencies: { pool: Queryable; sessionTokenKey: Buffer; keyring: Keyring; browserTokenIssuance: BrowserTokenIssuance }): void {
  const limits = dependencies.browserTokenIssuance;
  const perChannel = createIssuanceGate(limits.perChannel);
  const allChannels = createIssuanceGate(limits.global);
  const perAssistant = createIssuanceGate(limits.perAssistant);
  const refusals = createRecentMap<Refusal>(trackedRefusals, refusalLifetimeMs);
  const originKey = (assistantID: string, origin: string) => `${assistantID} ${createHash("sha256").update(origin).digest("base64url")}`;
  const recentRefusal = (assistantID: string, origin: string | undefined) => {
    const refusal = refusals.get(assistantID);
    if (refusal || origin === undefined) {
      return refusal;
    }
    return refusals.get(originKey(assistantID, origin));
  };
  const remember = (context: AppContext, key: string, refusal: Refusal) => {
    refusals.set(key, refusal);
    return http.fail(context, refusal.status, refusal.outcome);
  };
  const refuse = (context: AppContext, refusal: { retryAfter: string } | undefined) => {
    if (!refusal) {
      return undefined;
    }
    context.header("retry-after", refusal.retryAfter);
    return http.fail(context, 429, "sessionTokensBusy");
  };
  const busy = (context: AppContext, gate: IssuanceGate, key: string) => refuse(context, gate.admit(key));
  app.post(route, http.limitBody(bodyBytes), async (context) => {
    const request = await http.readBody(context, z.strictObject({}));
    if (request instanceof Response) {
      return request;
    }
    const assistantID = parseUUID(context.req.param("assistantID"));
    if (!assistantID) {
      return http.fail(context, 404, "assistantNotFound");
    }
    const channelID = channelOf(context);
    if (!channelID) {
      return http.fail(context, 401, "unauthenticated");
    }
    const origin = context.req.header("origin");
    const known = recentRefusal(assistantID, origin);
    if (known) {
      return http.fail(context, known.status, known.outcome);
    }
    const assistantBusy = refuse(context, perAssistant.peek(assistantID));
    if (assistantBusy) {
      return assistantBusy;
    }
    const channelKey = toB64u(channelID);
    const channelBusy = busy(context, perChannel, channelKey);
    if (channelBusy) {
      return channelBusy;
    }
    const routeBusy = busy(context, allChannels, "route");
    if (routeBusy) {
      perChannel.refund(channelKey);
      return routeBusy;
    }
    const proven = await verifyProof(context.req.header(browserKeyHeader), "sessionToken", channelID, assistantID);
    if (!proven) {
      return http.fail(context, 401, "unauthenticated");
    }
    const found = await readPublicAssistant(dependencies.pool, dependencies.keyring, assistantID);
    if (!found) {
      return remember(context, assistantID, { status: 404, outcome: "assistantNotFound" });
    }
    const { document } = found.assistant;
    if (document.access !== "noBackend") {
      return remember(context, assistantID, { status: 409, outcome: "sessionTokenRequired" });
    }
    if (!found.organizationApproved) {
      return remember(context, assistantID, { status: 403, outcome: "organizationPendingApproval" });
    }
    if (!document.publicAccess) {
      return remember(context, assistantID, { status: 403, outcome: "publicAccessOff" });
    }
    if (origin !== undefined && !document.allowedOrigins.includes(origin)) {
      return remember(context, originKey(assistantID, origin), { status: 403, outcome: "originNotAllowed" });
    }
    const refused = busy(context, perAssistant, assistantID);
    if (refused) {
      return refused;
    }
    const endUserID = await browserEndUserID(found.organizationID, assistantID, proven);
    const subject = { organizationID: found.organizationID, assistantID, endUserID, browserKey: toB64u(proven), promptVariables: {} };
    const minted = sealSessionToken(dependencies.sessionTokenKey, subject, Math.floor(Date.now() / 1000));
    return http.reply(context, 201, { token: minted.token, expiresAt: minted.expiresAt.toISOString(), expiresIn: minted.expiresIn });
  });
}
