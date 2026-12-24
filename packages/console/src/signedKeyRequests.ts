import {
  backOfficeKeyMessage,
  backOfficeKeySchema,
  backOfficeKeysPath,
} from "@usewisp/embed-protocol/backOfficeKey";
import type { BackOfficeKey } from "@usewisp/embed-protocol/backOfficeKey";
import {
  approvedKeySchema,
  enrollmentRotationMessage,
  enrollmentRotationPath,
  keyDecisionMessage,
  keyDecisionPath,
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

export async function registerBackOfficeKey(
  signing: Signing,
  key: Pick<BackOfficeKey, "assistantID" | "name" | "publicKey">,
): Promise<SignedOutcome<BackOfficeKey>> {
  const fields = await operationalFields(
    signing,
    (organizationID, requestID, timestamp) =>
      backOfficeKeyMessage(organizationID, requestID, timestamp, key),
  );
  if (!fields) {
    return passkeyNotUsed;
  }
  return readBody(
    await send(signing.connection, backOfficeKeysPath, { ...fields, ...key }),
    [201],
    backOfficeKeySchema,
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
