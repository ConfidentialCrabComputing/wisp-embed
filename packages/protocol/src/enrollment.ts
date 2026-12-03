import { z } from "zod";
import { concatBytes, fromB64u, u32, utf8 } from "./channelBytes.js";
import type { Bytes } from "./channelBytes.js";

export const enrollmentPurpose = "wisp-embed/enrollment/v1";
export const enrollmentPath = "/v1/enrollments";
export const enrollmentPublicKeyPath = "/v1/enrollment-public-key";
export const enrollmentValiditySeconds = 300;
export const enrollmentRequestIDBytes = 32;
export const enrollmentPublicKeyBytes = 32;
export const enrollmentSignatureBytes = 64;
export const maxEnrollmentNameLength = 80;

function b64uOfLength(length: number) {
  return z.string().refine((value) => fromB64u(value)?.length === length, {
    message: `Must be ${length} bytes in unpadded base64url`,
  });
}

export const enrollmentPublicKeySchema = b64uOfLength(enrollmentPublicKeyBytes);

export const signedRequestFields = {
  organizationID: z.uuid().regex(/^[0-9a-f-]+$/, { message: "Must be a lowercase UUID" }),
  requestID: b64uOfLength(enrollmentRequestIDBytes),
  timestamp: z.int().min(0),
  signature: b64uOfLength(enrollmentSignatureBytes),
};

export function b64uBetween(min: number, max: number) {
  return z.string().refine(
    (value) => {
      const length = fromB64u(value)?.length ?? -1;
      return length >= min && length <= max;
    },
    { message: `Must be ${min} to ${max} bytes in unpadded base64url` },
  );
}

export const credentialIDSchema = b64uBetween(16, 1023);
export const passkeyAssertionSchema = z.strictObject({
  credentialID: credentialIDSchema,
  authenticatorData: b64uBetween(37, 1024),
  clientDataJSON: b64uBetween(1, 2048),
  signature: b64uBetween(64, 160),
  userHandle: b64uBetween(1, 64).optional(),
});

export type PasskeyAssertion = z.infer<typeof passkeyAssertionSchema>;

/*
 * A request that the enrollment key or a passkey may sign: either the 64-byte
 * Ed25519 signature of the enrollment key, or a WebAuthn assertion whose
 * challenge is the SHA-256 of the same message. Exactly one of them.
 */
export function operationalRequestSchema<T extends z.ZodRawShape>(fields: T) {
  const base = {
    organizationID: signedRequestFields.organizationID,
    requestID: signedRequestFields.requestID,
    timestamp: signedRequestFields.timestamp,
    ...fields,
  };
  return z.union([
    z.strictObject({ ...base, signature: signedRequestFields.signature }),
    z.strictObject({ ...base, passkey: passkeyAssertionSchema }),
  ]);
}

export const enrollmentRequestSchema = z.strictObject({
  ...signedRequestFields,
  name: z
    .string()
    .min(1)
    .max(maxEnrollmentNameLength)
    .refine((value) => !value.includes("\u0000"), {
      message: "Text cannot contain a NUL character",
    })
    .optional(),
});

export type EnrollmentRequest = z.infer<typeof enrollmentRequestSchema>;

export const enrollmentAnswerSchema = z.object({
  organizationID: z.uuid(),
  apiKey: z.object({
    keyID: z.string(),
    name: z.string(),
    assistantIDs: z.null(),
    createdAt: z.string(),
    lastUsedAt: z.null(),
    key: z.string().regex(/^wek_[A-Za-z0-9_-]+$/),
  }),
});

export type EnrollmentAnswer = z.infer<typeof enrollmentAnswerSchema>;

export function enrollmentMessage(organizationID: string, requestID: Bytes, timestamp: number, name: string): Bytes {
  const fields = [utf8(enrollmentPurpose), utf8(organizationID), requestID, utf8(String(timestamp)), utf8(name)];
  return concatBytes(...fields.flatMap((field) => [u32(field.length), field]));
}

export function enrolledKeyName(requestID: string, name: string | undefined): string {
  return `${name ?? "enrollment"} ${requestID.slice(0, 16)}`;
}

export function isWithinEnrollmentWindow(timestamp: number, nowSeconds: number): boolean {
  return Math.abs(nowSeconds - timestamp) <= enrollmentValiditySeconds;
}
