import { z } from "zod";
import { toB64u, utf8 } from "./channelBytes.js";
import type { Bytes } from "./channelBytes.js";
import {
  b64uBetween,
  credentialIDSchema,
  maxEnrollmentNameLength,
  signedRequestFields,
} from "./enrollment.js";
import { signedMessage } from "./keyApproval.js";

export const passkeyRegistrationPurpose = "wisp-embed/passkey-registration/v1";
export const passkeyRemovalPurpose = "wisp-embed/passkey-removal/v1";
export const passkeyListPurpose = "wisp-embed/passkey-list/v1";
export const passkeysPath = "/v1/passkeys";
export const passkeyListPath = "/v1/passkeys/read";
export const passkeyRemovalPath = "/v1/passkey-removals";
export const maxPasskeys = 10;
export const passkeyAlgorithms = [-7, -8];

const transportSchema = z.enum([
  "ble",
  "hybrid",
  "internal",
  "nfc",
  "usb",
]);

export const passkeyRegistrationRequestSchema = z.strictObject({
  ...signedRequestFields,
  name: z
    .string()
    .min(1)
    .max(maxEnrollmentNameLength)
    .refine((value) => !value.includes("\u0000"), {
      message: "Text cannot contain a NUL character",
    }),
  credentialID: credentialIDSchema,
  attestationObject: b64uBetween(1, 4096),
  clientDataJSON: b64uBetween(1, 2048),
  transports: z.array(transportSchema).max(5),
});

export type PasskeyRegistrationRequest = z.infer<
  typeof passkeyRegistrationRequestSchema
>;

export const passkeyRemovalRequestSchema = z.strictObject({
  ...signedRequestFields,
  credentialID: credentialIDSchema,
});

export type PasskeyRemovalRequest = z.infer<typeof passkeyRemovalRequestSchema>;

export const passkeyListRequestSchema = z.strictObject({
  ...signedRequestFields,
});

export const passkeySchema = z.object({
  credentialID: z.string(),
  name: z.string(),
  backedUp: z.boolean(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});

export type Passkey = z.infer<typeof passkeySchema>;

export const passkeyRegisteredSchema = z.object({ credentialID: z.string() });

export const passkeyListSchema = z.object({ passkeys: z.array(passkeySchema) });

export async function passkeyChallenge(message: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", message));
}

export async function passkeyChallengeText(message: Bytes): Promise<string> {
  return toB64u(await passkeyChallenge(message));
}

export function passkeyUserID(organizationID: string): Bytes {
  return utf8(organizationID);
}

export function passkeyRegistrationMessage(
  organizationID: string,
  requestID: Bytes,
  timestamp: number,
  registration: Pick<
    PasskeyRegistrationRequest,
    | "name"
    | "credentialID"
    | "attestationObject"
    | "clientDataJSON"
    | "transports"
  >,
): Bytes {
  return signedMessage(
    passkeyRegistrationPurpose,
    organizationID,
    requestID,
    timestamp,
    [
      utf8(registration.credentialID),
      utf8(registration.name),
      utf8(registration.attestationObject),
      utf8(registration.clientDataJSON),
      utf8([...registration.transports].sort().join(",")),
    ],
  );
}

export function passkeyRemovalMessage(
  organizationID: string,
  requestID: Bytes,
  timestamp: number,
  credentialID: string,
): Bytes {
  return signedMessage(
    passkeyRemovalPurpose,
    organizationID,
    requestID,
    timestamp,
    [utf8(credentialID)],
  );
}

export function passkeyListMessage(
  organizationID: string,
  requestID: Bytes,
  timestamp: number,
): Bytes {
  return signedMessage(
    passkeyListPurpose,
    organizationID,
    requestID,
    timestamp,
    [],
  );
}
