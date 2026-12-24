import { z } from "zod";
import { fromB64u, toB64u, utf8 } from "./channelBytes.js";
import type { Bytes } from "./channelBytes.js";
import { b64uBetween, enrollmentPublicKeySchema, enrollmentRequestIDBytes, enrollmentSignatureBytes, operationalRequestSchema } from "./enrollment.js";
import { signedMessage } from "./keyApproval.js";

export const backOfficeKeyPurpose = "wisp-embed/back-office-key/v1";
export const staffPassPurpose = "wisp-embed/staff-pass/v1";
export const backOfficeKeysPath = "/v1/back-office-keys";
export const maxBackOfficeKeys = 20;
export const staffPassSeconds = 120;
export const maxStaffPassLength = 4096;
const passPrefix = "wsp_";

const externalID = z.string().min(1).max(256).regex(/^\P{Cs}*$/u, { message: "Must be well-formed Unicode" });
const lowercaseUUID = z.uuid().regex(/^[0-9a-f-]+$/, { message: "Must be a lowercase UUID" });

export const backOfficeKeyRequestSchema = operationalRequestSchema({
  assistantID: lowercaseUUID,
  name: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}]*$/u, { message: "Write it on one line" }),
  publicKey: enrollmentPublicKeySchema,
});

export type BackOfficeKeyRequest = z.infer<typeof backOfficeKeyRequestSchema>;

export const backOfficeKeySchema = z.object({
  keyID: z.uuid(),
  assistantID: z.uuid(),
  name: z.string(),
  publicKey: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});

export type BackOfficeKey = z.infer<typeof backOfficeKeySchema>;

export const backOfficeKeyListSchema = z.object({ backOfficeKeys: z.array(backOfficeKeySchema) });

export const staffPassSchema = z
  .strictObject({
    v: z.literal(1),
    passID: b64uBetween(enrollmentRequestIDBytes, enrollmentRequestIDBytes),
    keyID: lowercaseUUID,
    assistantID: lowercaseUUID,
    endUserID: externalID,
    usageGroupID: externalID.optional(),
    issuedAt: z.int(),
    expiresAt: z.int(),
  })
  .refine((pass) => pass.expiresAt > pass.issuedAt && pass.expiresAt - pass.issuedAt <= staffPassSeconds, { message: `A Staff Pass lasts ${staffPassSeconds} seconds at most` });

export type StaffPass = z.infer<typeof staffPassSchema>;

export function backOfficeKeyPath(keyID: string): string {
  return `${backOfficeKeysPath}/${encodeURIComponent(keyID)}`;
}

export function backOfficeSessionTokenPath(assistantID: string): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}/back-office-session-tokens`;
}

export function backOfficeKeyMessage(organizationID: string, requestID: Bytes, timestamp: number, key: Pick<BackOfficeKeyRequest, "assistantID" | "name" | "publicKey">): Bytes {
  return signedMessage(backOfficeKeyPurpose, organizationID, requestID, timestamp, [utf8(key.assistantID), utf8(key.name), utf8(key.publicKey)]);
}

function signedPart(payload: string): Bytes {
  return utf8(`${staffPassPurpose}.${payload}`);
}

/*
 * A Staff Pass names one staff member for one Assistant, for two minutes at
 * most, and is traded once: passID is 32 random bytes. The back office signs
 * it on its server with its Back-Office Key; the browser trades it for a
 * Session Token through the verified channel. It is
 * "wsp_", the JSON in base64url, a dot and the Ed25519 signature of
 * "wisp-embed/staff-pass/v1." followed by that same base64url text.
 */
export async function writeStaffPass(pass: StaffPass, sign: (message: Bytes) => Promise<Uint8Array> | Uint8Array): Promise<string> {
  const payload = toB64u(utf8(JSON.stringify(staffPassSchema.parse(pass))));
  return `${passPrefix}${payload}.${toB64u(Uint8Array.from(await sign(signedPart(payload))))}`;
}

export interface ReadStaffPass {
  pass: StaffPass;
  message: Bytes;
  signature: string;
}

export function readStaffPass(text: string): ReadStaffPass | undefined {
  if (text.length > maxStaffPassLength || !text.startsWith(passPrefix)) {
    return undefined;
  }
  const [payload = "", signature = "", ...rest] = text.slice(passPrefix.length).split(".");
  const bytes = fromB64u(payload);
  if (rest.length > 0 || !bytes || fromB64u(signature)?.length !== enrollmentSignatureBytes) {
    return undefined;
  }
  try {
    const parsed = staffPassSchema.safeParse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (!parsed.success) {
      return undefined;
    }
    return { pass: parsed.data, message: signedPart(payload), signature };
  } catch {
    return undefined;
  }
}
