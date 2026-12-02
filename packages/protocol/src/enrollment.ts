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
