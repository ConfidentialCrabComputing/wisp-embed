import { backOfficeKeyMessage, backOfficeKeyRequestSchema, backOfficeKeysPath, maxStaffPassLength, readStaffPass } from "@usewisp/embed-protocol/backOfficeKey";
import { toB64u } from "@usewisp/embed-protocol/channelBytes";
import type { Hono } from "hono";
import type pg from "pg";
import { z } from "zod";
import { readAssistant } from "./assistants.js";
import { requireCredential } from "./authentication.js";
import { backOfficeKeyConstraint, deleteBackOfficeKey, listBackOfficeKeys, lockVerifiedBackOfficeKey, registerBackOfficeKey, spendStaffPass } from "./backOfficeKeys.js";
import { channelOf } from "./browserAccess.js";
import { inTransaction } from "./database.js";
import { signedRefusal } from "./enrollmentRoutes.js";
import { parseUUID } from "./fieldSchemas.js";
import type { AppContext, Environment, Http } from "./http.js";
import { createIssuanceGate } from "./issuanceGate.js";
import type { BrowserTokenIssuance } from "./issuanceGate.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import { isUniqueConflict } from "./organizations.js";
import type { PasskeySettings } from "./passkeyStore.js";
import type { Keyring } from "./rootKey.js";
import { sealSessionToken } from "./sessionTokens.js";
import { enrollmentPublicKeyField, isSignedRefusal, requestIDBytes, signatureVerifies, withSignedRequest } from "./signedRequests.js";
import { readUsageGroupPolicy } from "./usageGroupLimits.js";

const itemRoute = `${backOfficeKeysPath}/:keyID`;
const tokenRoute = "/v1/assistants/:assistantID/back-office-session-tokens";
const clockSkewSeconds = 60;
const tokenSchema = z.strictObject({ pass: z.string().max(maxStaffPassLength) });

/*
 * The routes of Back-Office Keys. The enrollment key or a passkey registers
 * one, since it lets a back office name any End User of its Assistant; a
 * Member or an API key lists and revokes them. A browser trades a Staff Pass
 * for a Session Token without any credential of its own: the pass carries the
 * signature of the back office, for one Assistant and two minutes at most,
 * is traded once and only from an allowed origin of the Assistant.
 */
export function registerBackOfficeKeyRoutes(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: pg.Pool; verifierKey: Buffer; sessionTokenKey: Buffer; keyring: Keyring; enrollmentBindingKey: Buffer; memberAuth: MemberAuthSettings | undefined; passkeys: PasskeySettings | undefined; browserTokenIssuance: BrowserTokenIssuance },
): void {
  const { pool, keyring, enrollmentBindingKey } = dependencies;
  const credential = requireCredential(http, pool, dependencies.verifierKey, dependencies.memberAuth, "fullAccess", "apiKeyOrMember");
  const perChannel = createIssuanceGate(dependencies.browserTokenIssuance.perChannel);
  const allChannels = createIssuanceGate(dependencies.browserTokenIssuance.global);
  const missing = (context: AppContext) => http.fail(context, 404, "backOfficeKeyNotFound");

  app.post(backOfficeKeysPath, http.limitBody(), async (context) => {
    const request = await http.readBody(context, backOfficeKeyRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    if (!enrollmentPublicKeyField.safeParse(request.publicKey).success) {
      return http.invalid(context, [{ path: "publicKey", message: "Must be an Ed25519 public key" }]);
    }
    const message = backOfficeKeyMessage(request.organizationID, requestIDBytes(request), request.timestamp, request);
    const registered = await withSignedRequest(pool, enrollmentBindingKey, { request, signer: "operational", message, lock: "FOR UPDATE", allowSetupKey: true, passkeys: dependencies.passkeys }, (client) => registerBackOfficeKey(client, dependencies, request)).catch((error: unknown) => {
      if (isUniqueConflict(error, backOfficeKeyConstraint)) {
        return "backOfficeKeyInUse" as const;
      }
      throw error;
    });
    if (isSignedRefusal(registered)) {
      return signedRefusal(http, context, registered);
    }
    if (registered === "assistantNotFound") {
      return http.fail(context, 404, registered);
    }
    if (typeof registered === "string") {
      return http.fail(context, 409, registered);
    }
    return http.reply(context, 201, registered);
  });

  app.get(backOfficeKeysPath, credential, async (context) => http.reply(context, 200, { backOfficeKeys: await listBackOfficeKeys(pool, keyring, context.get("principal")) }));

  app.delete(itemRoute, credential, async (context) => {
    const keyID = parseUUID(context.req.param("keyID"));
    if (!keyID || !(await deleteBackOfficeKey(pool, context.get("principal"), keyID))) {
      return missing(context);
    }
    return http.noContent(context);
  });

  app.post(tokenRoute, http.limitBody(), async (context) => {
    const request = await http.readBody(context, tokenSchema);
    if (request instanceof Response) {
      return request;
    }
    const channelID = channelOf(context);
    const refused = () => http.fail(context, 401, "unauthenticated");
    if (!channelID) {
      return refused();
    }
    const channelKey = toB64u(channelID);
    const channelBusy = perChannel.admit(channelKey);
    const busy = channelBusy ?? allChannels.admit("route");
    if (busy && !channelBusy) {
      perChannel.refund(channelKey);
    }
    if (busy) {
      context.header("retry-after", busy.retryAfter);
      return http.fail(context, 429, "sessionTokensBusy");
    }
    const read = readStaffPass(request.pass);
    const now = Math.floor(Date.now() / 1000);
    if (!read || read.pass.assistantID !== parseUUID(context.req.param("assistantID")) || read.pass.expiresAt <= now || read.pass.issuedAt > now + clockSkewSeconds) {
      return refused();
    }
    const { pass } = read;
    const origin = context.req.header("origin");
    const minted = await inTransaction(pool, async (client) => {
      const key = await lockVerifiedBackOfficeKey(client, enrollmentBindingKey, pass.keyID);
      if (!key || key.assistantID !== pass.assistantID || !signatureVerifies(key.publicKey, read.message, read.signature)) {
        return refused();
      }
      const { organizationID, assistantID } = key;
      const assistant = await readAssistant(client, keyring, { organizationID, assistantIDs: null }, assistantID);
      if (assistant?.document.access !== "endUser") {
        return refused();
      }
      if (origin === undefined || !assistant.document.allowedOrigins.includes(origin)) {
        return http.fail(context, 403, "originNotAllowed");
      }
      if (assistant.document.prompt.variables.length > 0) {
        return http.invalid(context, [{ path: "pass", message: "A Staff Pass carries no Prompt Variable, and the Assistant declares some" }]);
      }
      if (pass.usageGroupID === undefined && (await readUsageGroupPolicy(client, organizationID)).required) {
        return http.invalid(context, [{ path: "pass", message: "This Organization requires a usage group on each Session Token" }]);
      }
      if (!(await spendStaffPass(client, organizationID, pass))) {
        return refused();
      }
      return sealSessionToken(dependencies.sessionTokenKey, { organizationID, assistantID, endUserID: pass.endUserID, usageGroupID: pass.usageGroupID, promptVariables: {} }, now);
    });
    if (minted instanceof Response) {
      return minted;
    }
    return http.reply(context, 201, { token: minted.token, expiresAt: minted.expiresAt.toISOString(), expiresIn: minted.expiresIn });
  });
}
