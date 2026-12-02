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
  operationalFields,
  passkeyNotUsed,
  readBody,
  readNoContent,
  send,
  signedFields,
} from "./signedRequests.js";
import type {
  KeySigning,
  RotationChange,
  SignedOutcome,
  Signing,
} from "./signedRequests.js";

export async function readPendingKey(
  signing: Signing,
  keyID: string,
): Promise<SignedOutcome<PendingKey>> {
  const fields = await operationalFields(
    signing,
    (organizationID, requestID, timestamp) =>
      pendingKeyReadMessage(organizationID, requestID, timestamp, keyID),
  );
  if (!fields) {
    return passkeyNotUsed;
  }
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
  const fields = await operationalFields(
    signing,
    (organizationID, requestID, timestamp) =>
      keyDecisionMessage(organizationID, requestID, timestamp, decided),
  );
  if (!fields) {
    return passkeyNotUsed;
  }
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
  signing: KeySigning,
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
