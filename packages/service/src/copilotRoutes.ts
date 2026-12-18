import { createHmac } from "node:crypto";
import { copilotSessionTokenPath } from "@usewisp/embed-protocol/sessionToken";
import type { Hono } from "hono";
import type pg from "pg";
import { readAssistant } from "./assistants.js";
import { requireCredential } from "./authentication.js";
import type { Environment, Http } from "./http.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import { lengthPrefixed } from "./rootKey.js";
import type { Keyring } from "./rootKey.js";
import { sealSessionToken } from "./sessionTokens.js";

export const copilotEndUserPurpose = "wisp-embed/copilot-end-user/v1";

export interface CopilotSettings {
  organizationID: string;
  assistantID: string;
  endUserKey: Buffer;
}

export function copilotEndUserID(endUserKey: Buffer, organizationID: string, userID: string): string {
  const digest = createHmac("sha256", endUserKey).update(lengthPrefixed([organizationID, userID])).digest("base64url");
  return `member-${digest}`;
}

/*
 * Mints a Session Token of the Console Copilot, an Assistant of the Wisp
 * Organization, for a signed-in Member of any Organization. The Copilot's
 * Organization and Assistant come from the service configuration only, and
 * the End User ID is a keyed hash of the Member's Organization and user, so
 * no Clerk ID leaves in clear and two Members never share a Conversation.
 */
export function registerCopilotRoutes(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: pg.Pool; verifierKey: Buffer; sessionTokenKey: Buffer; keyring: Keyring; memberAuth: MemberAuthSettings | undefined; copilot?: CopilotSettings },
): void {
  const { pool, verifierKey, sessionTokenKey, keyring, copilot } = dependencies;
  app.post(copilotSessionTokenPath, requireCredential(http, pool, verifierKey, dependencies.memberAuth, "anyKey", "memberOnly"), async (context) => {
    const member = context.get("principal");
    if (member.credential !== "member") {
      return http.fail(context, 403, "forbidden");
    }
    if (!copilot) {
      return http.fail(context, 404, "copilotUnavailable");
    }
    const assistant = await readAssistant(pool, keyring, { organizationID: copilot.organizationID, assistantIDs: null }, copilot.assistantID);
    if (!assistant || assistant.document.access === "noBackend") {
      return http.fail(context, 404, "copilotUnavailable");
    }
    const endUserID = copilotEndUserID(copilot.endUserKey, member.organizationID, member.userID);
    const minted = sealSessionToken(sessionTokenKey, { organizationID: copilot.organizationID, assistantID: copilot.assistantID, endUserID, promptVariables: {} }, Math.floor(Date.now() / 1000));
    return http.reply(context, 201, { token: minted.token, expiresAt: minted.expiresAt.toISOString(), expiresIn: minted.expiresIn });
  });
}
