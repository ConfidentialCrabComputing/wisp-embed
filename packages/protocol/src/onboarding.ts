import { z } from "zod";
import { fromB64u, utf8 } from "./channelBytes.js";
import type { Bytes } from "./channelBytes.js";
import {
  enrollmentPublicKeySchema,
  maxEnrollmentNameLength,
  signedRequestFields,
} from "./enrollment.js";
import { signedMessage } from "./keyApproval.js";

export const organizationRequestPurpose = "wisp-embed/organization-request/v1";
export const consoleLinkPurpose = "wisp-embed/console-link/v1";
export const memberDecisionPurpose = "wisp-embed/member-decision/v1";
export const organizationRequestPath = "/v1/organization-requests";
export const consoleLinkPath = "/v1/console-links";
export const memberDecisionPath = "/v1/member-decisions";
export const apiKeySecretBytes = 32;
export const pendingOrganizationLifetimeDays = 30;

const clerkOrganizationIDSchema = z
  .string()
  .regex(/^org_[A-Za-z0-9]+$/, { message: "Must be a Clerk organization ID" });
const clerkUserIDSchema = z
  .string()
  .regex(/^user_[A-Za-z0-9]+$/, { message: "Must be a Clerk user ID" });

export const organizationRequestSchema = z.strictObject({
  requestID: signedRequestFields.requestID,
  timestamp: signedRequestFields.timestamp,
  signature: signedRequestFields.signature,
  name: z
    .string()
    .min(1)
    .max(maxEnrollmentNameLength)
    .refine((value) => !value.includes("\u0000"), {
      message: "Text cannot contain a NUL character",
    }),
  enrollmentPublicKey: enrollmentPublicKeySchema,
  recoveryPublicKey: enrollmentPublicKeySchema,
  apiKeySecret: z
    .string()
    .refine((value) => fromB64u(value)?.length === apiKeySecretBytes, {
      message: `Must be ${apiKeySecretBytes} bytes in unpadded base64url`,
    }),
});

export type OrganizationRequest = z.infer<typeof organizationRequestSchema>;

export const organizationRequestAnswerSchema = z.object({
  organizationID: z.uuid(),
  keyID: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
});

export type OrganizationRequestAnswer = z.infer<
  typeof organizationRequestAnswerSchema
>;

export const consoleLinkRequestSchema = z.strictObject({
  ...signedRequestFields,
  clerkOrganizationID: clerkOrganizationIDSchema,
  memberUserID: clerkUserIDSchema,
});

export type ConsoleLinkRequest = z.infer<typeof consoleLinkRequestSchema>;

export const memberDecisionRequestSchema = z.strictObject({
  ...signedRequestFields,
  memberUserID: clerkUserIDSchema,
  decision: z.enum(["approve", "remove"]),
});

export type MemberDecisionRequest = z.infer<typeof memberDecisionRequestSchema>;

export function organizationRequestMessage(
  requestID: Bytes,
  timestamp: number,
  request: Pick<
    OrganizationRequest,
    "name" | "enrollmentPublicKey" | "recoveryPublicKey" | "apiKeySecret"
  >,
): Bytes {
  return signedMessage(organizationRequestPurpose, "", requestID, timestamp, [
    utf8(request.name),
    utf8(request.enrollmentPublicKey),
    utf8(request.recoveryPublicKey),
    utf8(request.apiKeySecret),
  ]);
}

export function consoleLinkMessage(
  organizationID: string,
  requestID: Bytes,
  timestamp: number,
  link: Pick<ConsoleLinkRequest, "clerkOrganizationID" | "memberUserID">,
): Bytes {
  return signedMessage(
    consoleLinkPurpose,
    organizationID,
    requestID,
    timestamp,
    [utf8(link.clerkOrganizationID), utf8(link.memberUserID)],
  );
}

export function memberDecisionMessage(
  organizationID: string,
  requestID: Bytes,
  timestamp: number,
  decision: Pick<MemberDecisionRequest, "memberUserID" | "decision">,
): Bytes {
  return signedMessage(
    memberDecisionPurpose,
    organizationID,
    requestID,
    timestamp,
    [utf8(decision.memberUserID), utf8(decision.decision)],
  );
}

export function apiKeyOf(keyID: string, apiKeySecret: string): string {
  return `wek_${keyID}_${apiKeySecret}`;
}

/*
 * Formats the SHA-256 digest of an enrollment public key as eight groups of
 * four hex digits. The command, the service and the Console compute the
 * digest with their own platform, so the Operator and the customer compare
 * the same text.
 */
export function fingerprintOf(digest: Bytes): string {
  const hex = Array.from(digest.slice(0, 16), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return hex.match(/.{4}/g)?.join("-") ?? hex;
}
