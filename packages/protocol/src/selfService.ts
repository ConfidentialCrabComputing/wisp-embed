import { z } from "zod";
import { utf8 } from "./channelBytes.js";
import type { Bytes } from "./channelBytes.js";
import { enrollmentPublicKeySchema, passkeyAssertionSchema, signedRequestFields } from "./enrollment.js";
import { signedMessage } from "./keyApproval.js";

export const selfServicePath = "/v1/self-service";
export const activationPath = "/v1/self-service/activations";
export const keyTakeoverPath = "/v1/key-takeovers";
export const limitRequestPath = "/v1/limit-requests";
export const activationPurpose = "wisp-embed/self-service-activation/v1";
export const keyTakeoverPurpose = "wisp-embed/key-takeover/v1";

export const selfServiceSchema = z.object({ monthlyTokenLimit: z.int() });

export const activationRequestSchema = z.strictObject({
  ...signedRequestFields,
  clerkOrganizationID: z.string().regex(/^org_[A-Za-z0-9]+$/, { message: "Must be a Clerk organization ID" }),
  memberUserID: z.string().regex(/^user_[A-Za-z0-9]+$/, { message: "Must be a Clerk user ID" }),
});

export type ActivationRequest = z.output<typeof activationRequestSchema>;

export const keyTakeoverRequestSchema = z.strictObject({
  organizationID: signedRequestFields.organizationID,
  requestID: signedRequestFields.requestID,
  timestamp: signedRequestFields.timestamp,
  passkey: passkeyAssertionSchema,
  enrollmentPublicKey: enrollmentPublicKeySchema,
  recoveryPublicKey: enrollmentPublicKeySchema,
});

export type KeyTakeoverRequest = z.output<typeof keyTakeoverRequestSchema>;

export function activationMessage(organizationID: string, requestID: Bytes, timestamp: number, activation: Pick<ActivationRequest, "clerkOrganizationID" | "memberUserID">): Bytes {
  return signedMessage(activationPurpose, organizationID, requestID, timestamp, [utf8(activation.clerkOrganizationID), utf8(activation.memberUserID)]);
}

export function keyTakeoverMessage(organizationID: string, requestID: Bytes, timestamp: number, keys: Pick<KeyTakeoverRequest, "enrollmentPublicKey" | "recoveryPublicKey">): Bytes {
  return signedMessage(keyTakeoverPurpose, organizationID, requestID, timestamp, [utf8(keys.enrollmentPublicKey), utf8(keys.recoveryPublicKey)]);
}
