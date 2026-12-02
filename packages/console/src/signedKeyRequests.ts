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
  PendingKey,
} from "@usewisp/embed-protocol/keyApproval";
import {
  readBody,
  readNoContent,
  send,
  signedFields,
} from "./signedRequests.js";
import type {
  RotationChange,
  SignedOutcome,
  Signing,
} from "./signedRequests.js";

export async function readPendingKey(
  signing: Signing,
  keyID: string,
): Promise<SignedOutcome<PendingKey>> {
  const fields = await signedFields(
    signing.signer,
    signing.organizationID,
    (organizationID, requestID, timestamp) =>
      pendingKeyReadMessage(organizationID, requestID, timestamp, keyID),
  );
  return readBody(
    await send(signing.connection, pendingKeyReadPath, { ...fields, keyID }),
    [200],
    pendingKeySchema,
  );
}

async function sendDecision(
  signing: Signing,
  pending: PendingKey,
  decision: "approve" | "reject",
): Promise<Response | SignedOutcome<never>> {
  const decided = {
    keyID: pending.keyID,
    decision,
    name: pending.name,
    assistantIDs: pending.assistantIDs,
  };
  const fields = await signedFields(
    signing.signer,
    signing.organizationID,
    (organizationID, requestID, timestamp) =>
      keyDecisionMessage(organizationID, requestID, timestamp, decided),
  );
  return send(signing.connection, keyDecisionPath, { ...fields, ...decided });
}

export async function approvePendingKey(
  signing: Signing,
  pending: PendingKey,
): Promise<SignedOutcome<ApprovedKey>> {
  return readBody(
    await sendDecision(signing, pending, "approve"),
    [200],
    approvedKeySchema,
  );
}

export async function rejectPendingKey(
  signing: Signing,
  pending: PendingKey,
): Promise<SignedOutcome<void>> {
  return readNoContent(await sendDecision(signing, pending, "reject"));
}

export async function rotateEnrollmentKey(
  signing: Signing,
  change: RotationChange,
): Promise<SignedOutcome<void>> {
  const fields = await signedFields(
    signing.signer,
    signing.organizationID,
    (organizationID, requestID, timestamp) =>
      enrollmentRotationMessage(organizationID, requestID, timestamp, change),
  );
  return readNoContent(
    await send(signing.connection, enrollmentRotationPath, {
      ...fields,
      ...change,
    }),
  );
}
