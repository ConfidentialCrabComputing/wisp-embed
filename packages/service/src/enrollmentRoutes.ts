import {
  enrollmentPath,
  enrollmentRequestSchema,
} from "@usewisp/embed-protocol/enrollment";
import {
  enrollmentRotationPath,
  enrollmentRotationRequestSchema,
  keyDecisionMessage,
  keyDecisionPath,
  keyDecisionRequestSchema,
  pendingKeyReadMessage,
  pendingKeyReadPath,
  pendingKeyReadRequestSchema,
} from "@usewisp/embed-protocol/keyApproval";
import type { Hono } from "hono";
import type pg from "pg";
import { enroll, rotateEnrollmentKey } from "./enrollment.js";
import { enrollmentPublicKeyField, isSignedRefusal, requestIDBytes, withSignedRequest } from "./signedRequests.js";
import type { SignedRefusal } from "./signedRequests.js";
import type { AppContext, Environment, Http } from "./http.js";
import { decidePendingKey, readPendingKey } from "./pendingKeys.js";
import type { PasskeySettings } from "./passkeyStore.js";
import type { Keyring } from "./rootKey.js";

export function signedRefusal(
  http: Http,
  context: AppContext,
  outcome: SignedRefusal,
): Response {
  if (outcome === "requestReplayed") {
    return http.fail(context, 409, outcome);
  }
  if (outcome === "organizationPendingApproval") {
    return http.fail(context, 403, outcome);
  }
  return http.fail(context, 401, outcome);
}

export function registerEnrollmentRoutes(
  app: Hono<Environment>,
  http: Http,
  dependencies: {
    pool: pg.Pool;
    verifierKey: Buffer;
    keyring: Keyring;
    enrollmentBindingKey: Buffer;
    passkeys: PasskeySettings | undefined;
  },
): void {
  const { pool, keyring, enrollmentBindingKey } = dependencies;
  app.post(enrollmentPath, http.limitBody(), async (context) => {
    const request = await http.readBody(context, enrollmentRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    const enrolled = await enroll(pool, dependencies, request);
    if (enrolled === "unauthenticated") {
      return http.fail(context, 401, enrolled);
    }
    if (enrolled === "enrollmentReplayed") {
      return http.fail(context, 409, enrolled);
    }
    if (enrolled === "organizationPendingApproval") {
      return http.fail(context, 403, enrolled);
    }
    return http.reply(context, 201, enrolled);
  });
  app.post(pendingKeyReadPath, http.limitBody(), async (context) => {
    const request = await http.readBody(context, pendingKeyReadRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    const message = pendingKeyReadMessage(
      request.organizationID,
      requestIDBytes(request),
      request.timestamp,
      request.keyID,
    );
    const read = await withSignedRequest(
      pool,
      enrollmentBindingKey,
      { request, signer: "operational", message, lock: "FOR NO KEY UPDATE", passkeys: dependencies.passkeys },
      (client) =>
        readPendingKey(client, keyring, request.organizationID, request.keyID),
    );
    if (isSignedRefusal(read)) {
      return signedRefusal(http, context, read);
    }
    if (read === "apiKeyNotFound") {
      return http.fail(context, 404, read);
    }
    return http.reply(context, 200, read);
  });
  app.post(keyDecisionPath, http.limitBody(), async (context) => {
    const request = await http.readBody(context, keyDecisionRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    const message = keyDecisionMessage(
      request.organizationID,
      requestIDBytes(request),
      request.timestamp,
      request,
    );
    const decided = await withSignedRequest(
      pool,
      enrollmentBindingKey,
      { request, signer: "operational", message, lock: "FOR NO KEY UPDATE", passkeys: dependencies.passkeys },
      (client) =>
        decidePendingKey(client, dependencies, request.organizationID, request),
    );
    if (isSignedRefusal(decided)) {
      return signedRefusal(http, context, decided);
    }
    if (decided === "apiKeyNotFound") {
      return http.fail(context, 404, decided);
    }
    if (decided === "pendingKeyChanged") {
      return http.fail(context, 409, decided);
    }
    if (decided === "rejected") {
      return http.noContent(context);
    }
    return http.reply(context, 200, decided);
  });
  app.post(enrollmentRotationPath, http.limitBody(), async (context) => {
    const request = await http.readBody(
      context,
      enrollmentRotationRequestSchema,
    );
    if (request instanceof Response) {
      return request;
    }
    const invalidKeys = [
      request.enrollmentPublicKey,
      request.recoveryPublicKey,
    ].filter(
      (publicKey) =>
        publicKey !== undefined &&
        !enrollmentPublicKeyField.safeParse(publicKey).success,
    );
    if (invalidKeys.length > 0) {
      return http.invalid(context, [
        {
          path: "enrollmentPublicKey",
          message: "Must be an Ed25519 public key",
        },
      ]);
    }
    const rotated = await rotateEnrollmentKey(
      pool,
      enrollmentBindingKey,
      request,
    );
    if (isSignedRefusal(rotated)) {
      return signedRefusal(http, context, rotated);
    }
    if (rotated === "recoveryKeyLocked") {
      return http.fail(context, 403, rotated);
    }
    if (rotated === "enrollmentKeyInUse") {
      return http.fail(context, 409, rotated);
    }
    return http.noContent(context);
  });
}
