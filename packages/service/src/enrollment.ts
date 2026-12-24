import { enrolledKeyName, enrollmentMessage } from "@usewisp/embed-protocol/enrollment";
import type { EnrollmentRequest } from "@usewisp/embed-protocol/enrollment";
import { enrollmentRotationMessage } from "@usewisp/embed-protocol/keyApproval";
import type { EnrollmentRotationRequest } from "@usewisp/embed-protocol/keyApproval";
import type pg from "pg";
import { createAPIKey } from "./apiKeys.js";
import type { CreatedAPIKey, CredentialKeys } from "./apiKeys.js";
import { enrollmentBinding, requestIDBytes, signerBinding, withSignedRequest } from "./signedRequests.js";
import type { SignedOutcome } from "./signedRequests.js";
import { enrollmentKeyConstraint, isUniqueConflict } from "./organizations.js";
import { removeAllPasskeys } from "./passkeyStore.js";

export const enrollmentBindingPurpose = "wisp-embed/enrollment-key-binding/v1";

export interface EnrollmentKeys extends CredentialKeys {
  enrollmentBindingKey: Buffer;
}

export type Enrollment =
  | { organizationID: string; apiKey: CreatedAPIKey }
  | "unauthenticated"
  | "enrollmentReplayed"
  | "organizationPendingApproval";

export async function enroll(
  pool: pg.Pool,
  keys: EnrollmentKeys,
  request: EnrollmentRequest,
): Promise<Enrollment> {
  const { organizationID } = request;
  const message = enrollmentMessage(
    organizationID,
    requestIDBytes(request),
    request.timestamp,
    request.name ?? "",
  );
  const outcome = await withSignedRequest(
    pool,
    keys.enrollmentBindingKey,
    { request, signer: "enrollment", message, lock: "FOR NO KEY UPDATE" },
    async (client) => {
      const apiKey = await createAPIKey(client, keys, {
        organizationID,
        name: enrolledKeyName(request.requestID, request.name),
        assistantIDs: null,
      });
      return { organizationID, apiKey };
    },
  );
  if (outcome === "requestReplayed") {
    return "enrollmentReplayed";
  }
  return outcome;
}

export type Rotation = SignedOutcome<"rotated" | "recoveryKeyLocked"> | "enrollmentKeyInUse";

/*
 * Replaces the enrollment public key for a request signed by the current
 * enrollment key or by the recovery key, under the Organization row lock that
 * enrollment, key creation and approval also take. The enrollment key can set
 * a recovery key only when none is set; only the recovery key replaces an
 * existing one, so a stolen enrollment key cannot lock the owner out. With
 * revokeAllKeys, every API key of the Organization is deleted in the same
 * transaction, pending ones included. A rotation signed by the recovery key
 * also removes every passkey. An enrollment key that another Organization
 * holds is refused.
 */
export async function rotateEnrollmentKey(
  pool: pg.Pool,
  bindingKey: Buffer,
  request: EnrollmentRotationRequest,
): Promise<Rotation> {
  const { organizationID } = request;
  const message = enrollmentRotationMessage(
    organizationID,
    requestIDBytes(request),
    request.timestamp,
    request,
  );
  return withSignedRequest(
    pool,
    bindingKey,
    { request, signer: request.signer, message, lock: "FOR UPDATE" },
    async (client) => {
      const enrollmentKey = Buffer.from(
        request.enrollmentPublicKey,
        "base64url",
      );
      if (request.recoveryPublicKey !== undefined) {
        const { rows } = await client.query<{ present: boolean }>(
          "SELECT recovery_public_key IS NOT NULL AS present FROM organizations WHERE organization_id = $1",
          [organizationID],
        );
        if (rows[0]?.present && request.signer !== "recovery") {
          return "recoveryKeyLocked";
        }
        const recoveryKey = Buffer.from(request.recoveryPublicKey, "base64url");
        await client.query(
          "UPDATE organizations SET recovery_public_key = $2, recovery_binding = $3 WHERE organization_id = $1",
          [
            organizationID,
            recoveryKey,
            signerBinding(bindingKey, "recovery", organizationID, recoveryKey),
          ],
        );
      }
      await client.query(
        "UPDATE organizations SET enrollment_public_key = $2, enrollment_binding = $3 WHERE organization_id = $1",
        [
          organizationID,
          enrollmentKey,
          enrollmentBinding(bindingKey, organizationID, enrollmentKey),
        ],
      );
      if (request.signer === "recovery") {
        await removeAllPasskeys(client, organizationID);
      }
      if (request.revokeAllKeys) {
        await client.query("DELETE FROM api_keys WHERE organization_id = $1", [
          organizationID,
        ]);
        await client.query(
          "DELETE FROM back_office_keys WHERE organization_id = $1",
          [organizationID],
        );
      }
      return "rotated" as const;
    },
  ).catch((error: unknown) => {
    if (isUniqueConflict(error, enrollmentKeyConstraint)) {
      return "enrollmentKeyInUse" as const;
    }
    throw error;
  });
}
