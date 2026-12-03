import {
  approvedKeySchema,
  enrollmentRotationMessage,
  enrollmentRotationPath,
  keyDecisionMessage,
  keyDecisionPath,
  pendingKeyReadMessage,
  pendingKeyReadPath,
  pendingKeySchema,
} from "@usewisp/embed-protocol/keyApproval";
import type {
  ApprovedKey,
  EnrollmentRotationRequest,
  PendingKey,
} from "@usewisp/embed-protocol/keyApproval";
import { expect, expectNoContent, send, signed } from "./signedRequests.js";
import type { SignerOptions } from "./signedRequests.js";

export async function readPendingKey(
  options: SignerOptions,
  keyID: string,
): Promise<PendingKey> {
  const fields = signed(options, (requestID, timestamp) =>
    pendingKeyReadMessage(
      options.organizationID.toLowerCase(),
      requestID,
      timestamp,
      keyID,
    ),
  );
  return expect(
    await send(options, pendingKeyReadPath, { ...fields, keyID }),
    200,
    pendingKeySchema,
  );
}

async function sendDecision(
  options: SignerOptions,
  pending: PendingKey,
  decision: "approve" | "reject",
): Promise<Response> {
  const fields = {
    keyID: pending.keyID,
    decision,
    name: pending.name,
    assistantIDs: pending.assistantIDs,
  };
  const signature = signed(options, (requestID, timestamp) =>
    keyDecisionMessage(
      options.organizationID.toLowerCase(),
      requestID,
      timestamp,
      fields,
    ),
  );
  return send(options, keyDecisionPath, { ...signature, ...fields });
}

export async function approvePendingKey(
  options: SignerOptions,
  pending: PendingKey,
): Promise<ApprovedKey> {
  return expect(
    await sendDecision(options, pending, "approve"),
    200,
    approvedKeySchema,
  );
}

export async function rejectPendingKey(
  options: SignerOptions,
  pending: PendingKey,
): Promise<void> {
  await expectNoContent(await sendDecision(options, pending, "reject"));
}

export type RotationChange = Pick<
  EnrollmentRotationRequest,
  "signer" | "enrollmentPublicKey" | "recoveryPublicKey" | "revokeAllKeys"
>;

/*
 * Replaces the enrollment public key, and sets the recovery public key when
 * the change names one. The private key signs as the signer the change names:
 * the current enrollment key, or the recovery key.
 */
export async function rotateEnrollmentKey(
  options: SignerOptions,
  change: RotationChange,
): Promise<void> {
  const fields = signed(options, (requestID, timestamp) =>
    enrollmentRotationMessage(
      options.organizationID.toLowerCase(),
      requestID,
      timestamp,
      change,
    ),
  );
  await expectNoContent(
    await send(options, enrollmentRotationPath, { ...fields, ...change }),
  );
}
