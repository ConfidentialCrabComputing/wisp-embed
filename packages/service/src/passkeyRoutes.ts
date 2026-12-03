import {
  maxPasskeys,
  passkeyListMessage,
  passkeyListPath,
  passkeyListRequestSchema,
  passkeyRegistrationMessage,
  passkeyRegistrationRequestSchema,
  passkeyRemovalMessage,
  passkeyRemovalPath,
  passkeyRemovalRequestSchema,
  passkeysPath,
} from "@usewisp/embed-protocol/passkeys";
import type { Hono } from "hono";
import type pg from "pg";
import { requireCredential } from "./authentication.js";
import { signedRefusal } from "./enrollmentRoutes.js";
import type { Environment, Http } from "./http.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import { isUniqueConflict } from "./organizations.js";
import { countPasskeys, insertPasskey, listPasskeys, passkeyCredentialConstraint, readPasskey, removePasskey } from "./passkeyStore.js";
import type { PasskeySettings } from "./passkeyStore.js";
import { verifyPasskeyRegistration } from "./passkeyVerification.js";
import type { Keyring } from "./rootKey.js";
import { isSignedRefusal, requestIDBytes, withSignedRequest } from "./signedRequests.js";

/*
 * Passkeys of an Organization. Only the enrollment key registers, removes or
 * lists them with a signed request; a passkey cannot manage passkeys. API keys
 * and approved Members read the list.
 */
export function registerPasskeyRoutes(
  app: Hono<Environment>,
  http: Http,
  dependencies: {
    pool: pg.Pool;
    verifierKey: Buffer;
    keyring: Keyring;
    enrollmentBindingKey: Buffer;
    memberAuth: MemberAuthSettings | undefined;
    passkeys: PasskeySettings | undefined;
  },
): void {
  const { pool, keyring, enrollmentBindingKey } = dependencies;
  const credential = requireCredential(http, pool, dependencies.verifierKey, dependencies.memberAuth, "anyKey", "apiKeyOrMember");
  app.get(passkeysPath, credential, async (context) => {
    return http.reply(context, 200, { passkeys: await listPasskeys(pool, keyring, context.get("principal").organizationID) });
  });
  app.post(passkeysPath, http.limitBody(), async (context) => {
    const request = await http.readBody(context, passkeyRegistrationRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    const settings = dependencies.passkeys;
    if (!settings) {
      return http.fail(context, 409, "passkeysDisabled");
    }
    const { organizationID } = request;
    const message = passkeyRegistrationMessage(organizationID, requestIDBytes(request), request.timestamp, request);
    const outcome = await withSignedRequest(
      pool,
      enrollmentBindingKey,
      { request, signer: "enrollment", message, lock: "FOR UPDATE", allowPending: true },
      async (client) => {
        const passkey = await verifyPasskeyRegistration(settings, request);
        if (!passkey) {
          return "passkeyInvalid" as const;
        }
        if ((await countPasskeys(client, organizationID)) >= maxPasskeys) {
          return "tooManyPasskeys" as const;
        }
        if (await readPasskey(client, organizationID, passkey.credentialID)) {
          return "passkeyInUse" as const;
        }
        await insertPasskey(client, keyring, settings, organizationID, passkey);
        return "registered" as const;
      },
    ).catch((error: unknown) => {
      if (isUniqueConflict(error, passkeyCredentialConstraint)) {
        return "passkeyInUse" as const;
      }
      throw error;
    });
    if (isSignedRefusal(outcome)) {
      return signedRefusal(http, context, outcome);
    }
    if (outcome === "passkeyInvalid") {
      return http.fail(context, 400, outcome);
    }
    if (outcome === "tooManyPasskeys" || outcome === "passkeyInUse") {
      return http.fail(context, 409, outcome);
    }
    return http.reply(context, 201, { credentialID: request.credentialID });
  });
  app.post(passkeyRemovalPath, http.limitBody(), async (context) => {
    const request = await http.readBody(context, passkeyRemovalRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    const message = passkeyRemovalMessage(request.organizationID, requestIDBytes(request), request.timestamp, request.credentialID);
    const outcome = await withSignedRequest(
      pool,
      enrollmentBindingKey,
      { request, signer: "enrollment", message, lock: "FOR UPDATE" },
      (client) => removePasskey(client, request.organizationID, Buffer.from(request.credentialID, "base64url")),
    );
    if (isSignedRefusal(outcome)) {
      return signedRefusal(http, context, outcome);
    }
    if (!outcome) {
      return http.fail(context, 404, "passkeyNotFound");
    }
    return http.noContent(context);
  });
  app.post(passkeyListPath, http.limitBody(), async (context) => {
    const request = await http.readBody(context, passkeyListRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    const message = passkeyListMessage(request.organizationID, requestIDBytes(request), request.timestamp);
    const outcome = await withSignedRequest(
      pool,
      enrollmentBindingKey,
      { request, signer: "enrollment", message, lock: "FOR NO KEY UPDATE" },
      (client) => listPasskeys(client, keyring, request.organizationID),
    );
    if (isSignedRefusal(outcome)) {
      return signedRefusal(http, context, outcome);
    }
    return http.reply(context, 200, { passkeys: outcome });
  });
}
