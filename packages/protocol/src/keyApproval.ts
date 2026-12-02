import { z } from "zod";
import { concatBytes, u32, utf8 } from "./channelBytes.js";
import type { Bytes } from "./channelBytes.js";
import {
  enrollmentPublicKeySchema,
  signedRequestFields,
} from "./enrollment.js";

export const pendingKeyReadPurpose = "wisp-embed/pending-key-read/v1";
export const keyDecisionPurpose = "wisp-embed/key-decision/v1";
export const enrollmentRotationPurpose = "wisp-embed/enrollment-rotation/v1";
export const pendingKeyReadPath = "/v1/pending-api-keys/read";
export const keyDecisionPath = "/v1/pending-api-keys/decision";
export const enrollmentRotationPath = "/v1/enrollment-key-rotations";
export const pendingKeyLifetimeSeconds = 86_400;
export const maxPendingKeys = 20;

const keyIDSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{22}$/, { message: "Must be an API key ID" });
const assistantIDsSchema = z.array(z.uuid()).min(1).max(100).nullable();

export const pendingKeyReadRequestSchema = z.strictObject({
  ...signedRequestFields,
  keyID: keyIDSchema,
});

export type PendingKeyReadRequest = z.infer<typeof pendingKeyReadRequestSchema>;

export const keyDecisionRequestSchema = z.strictObject({
  ...signedRequestFields,
  keyID: keyIDSchema,
  decision: z.enum(["approve", "reject"]),
  name: z.string().min(1).max(200),
  assistantIDs: assistantIDsSchema,
});

export type KeyDecisionRequest = z.infer<typeof keyDecisionRequestSchema>;

export const enrollmentRotationRequestSchema = z.strictObject({
  ...signedRequestFields,
  signer: z.enum(["enrollment", "recovery"]),
  enrollmentPublicKey: enrollmentPublicKeySchema,
  recoveryPublicKey: enrollmentPublicKeySchema.optional(),
  revokeAllKeys: z.boolean(),
});

export type EnrollmentRotationRequest = z.infer<
  typeof enrollmentRotationRequestSchema
>;

export const pendingKeySchema = z.object({
  keyID: z.string(),
  name: z.string(),
  assistantIDs: z.array(z.string()).nullable(),
  createdByMember: z.string().nullable(),
  createdAt: z.string(),
  pendingUntil: z.string(),
});

export type PendingKey = z.infer<typeof pendingKeySchema>;

export const approvedKeySchema = z.object({
  keyID: z.string(),
  name: z.string(),
  assistantIDs: z.array(z.string()).nullable(),
  createdByMember: z.string().nullable(),
  createdAt: z.string(),
  key: z.string().regex(/^wek_[A-Za-z0-9_-]+$/),
});

export type ApprovedKey = z.infer<typeof approvedKeySchema>;

export function signedMessage(
  purpose: string,
  organizationID: string,
  requestID: Bytes,
  timestamp: number,
  fields: Bytes[],
): Bytes {
  const all = [
    utf8(purpose),
    utf8(organizationID),
    requestID,
    utf8(String(timestamp)),
    ...fields,
  ];
  return concatBytes(...all.flatMap((field) => [u32(field.length), field]));
}

export function reachFields(assistantIDs: string[] | null): Bytes[] {
  if (assistantIDs === null) {
    return [utf8("all")];
  }
  return [
    utf8("some"),
    utf8(String(assistantIDs.length)),
    ...[...assistantIDs].sort().map(utf8),
  ];
}

export function pendingKeyReadMessage(
  organizationID: string,
  requestID: Bytes,
  timestamp: number,
  keyID: string,
): Bytes {
  return signedMessage(
    pendingKeyReadPurpose,
    organizationID,
    requestID,
    timestamp,
    [utf8(keyID)],
  );
}

export function keyDecisionMessage(
  organizationID: string,
  requestID: Bytes,
  timestamp: number,
  decision: Pick<
    KeyDecisionRequest,
    "keyID" | "decision" | "name" | "assistantIDs"
  >,
): Bytes {
  return signedMessage(
    keyDecisionPurpose,
    organizationID,
    requestID,
    timestamp,
    [
      utf8(decision.keyID),
      utf8(decision.decision),
      utf8(decision.name),
      ...reachFields(decision.assistantIDs),
    ],
  );
}

export function enrollmentRotationMessage(
  organizationID: string,
  requestID: Bytes,
  timestamp: number,
  rotation: Pick<
    EnrollmentRotationRequest,
    "signer" | "enrollmentPublicKey" | "recoveryPublicKey" | "revokeAllKeys"
  >,
): Bytes {
  let revoke = "keep";
  if (rotation.revokeAllKeys) {
    revoke = "revokeAll";
  }
  return signedMessage(
    enrollmentRotationPurpose,
    organizationID,
    requestID,
    timestamp,
    [
      utf8(rotation.signer),
      utf8(rotation.enrollmentPublicKey),
      utf8(rotation.recoveryPublicKey ?? ""),
      utf8(revoke),
    ],
  );
}
