import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { maxSessionTokenLength } from "@usewisp/embed-protocol/sessionToken";
import { z } from "zod";

export const sessionTokenPurpose = "wisp-embed/session-token/v1";
const sessionTokenSeconds = 900;
const prefix = "wst_";
const version = 1;
const versionBytes = 1;
const nonceBytes = 12;
const tagBytes = 16;
const headerBytes = versionBytes + nonceBytes;
const minClaimsBytes = 2;
const expiredGraceSeconds = 300;
const futureSkewSeconds = 60;
const associatedData = Buffer.concat([Buffer.from(prefix), Buffer.from([version]), Buffer.from(sessionTokenPurpose)]);

const claimsSchema = z
  .strictObject({
    organizationID: z.uuid(),
    assistantID: z.uuid(),
    endUserID: z.string().min(1),
    usageGroupID: z.string().min(1).optional(),
    browserKey: z.string().min(1).optional(),
    keyBound: z.literal(true).optional(),
    installationID: z.uuid().optional(),
    promptVariables: z.record(z.string(), z.string()),
    issuedAt: z.int(),
    expiresAt: z.int(),
  })
  .refine((claims) => claims.expiresAt - claims.issuedAt === sessionTokenSeconds);

export type SessionTokenClaims = z.output<typeof claimsSchema>;

export type Verification = { state: "valid" | "expired" | "stale"; claims: SessionTokenClaims } | { state: "invalid" };

export function sealSessionToken(
  key: Buffer,
  subject: Pick<SessionTokenClaims, "organizationID" | "assistantID" | "endUserID" | "usageGroupID" | "browserKey" | "keyBound" | "installationID" | "promptVariables">,
  nowSeconds: number,
): { token: string; expiresAt: Date; expiresIn: number } {
  const claims: SessionTokenClaims = { ...subject, issuedAt: nowSeconds, expiresAt: nowSeconds + sessionTokenSeconds };
  const nonce = randomBytes(nonceBytes);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(associatedData);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(claims), "utf8"), cipher.final()]);
  const sealed = Buffer.concat([Buffer.from([version]), nonce, ciphertext, cipher.getAuthTag()]);
  return { token: `${prefix}${sealed.toString("base64url")}`, expiresAt: new Date(claims.expiresAt * 1000), expiresIn: sessionTokenSeconds };
}

function open(key: Buffer, token: string): unknown {
  if (token.length > maxSessionTokenLength || !token.startsWith(prefix)) {
    return undefined;
  }
  const body = token.slice(prefix.length);
  const sealed = Buffer.from(body, "base64url");
  if (sealed.toString("base64url") !== body || sealed.length < headerBytes + minClaimsBytes + tagBytes || sealed[0] !== version) {
    return undefined;
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(versionBytes, headerBytes));
    decipher.setAAD(associatedData);
    decipher.setAuthTag(sealed.subarray(sealed.length - tagBytes));
    const plaintext = Buffer.concat([decipher.update(sealed.subarray(headerBytes, sealed.length - tagBytes)), decipher.final()]);
    return JSON.parse(plaintext.toString("utf8"));
  } catch {
    return undefined;
  }
}

export function verifySessionToken(key: Buffer, token: string, nowSeconds: number): Verification {
  const parsed = claimsSchema.safeParse(open(key, token));
  if (!parsed.success || parsed.data.issuedAt > nowSeconds + futureSkewSeconds) {
    return { state: "invalid" };
  }
  const claims = parsed.data;
  if (nowSeconds < claims.expiresAt) {
    return { state: "valid", claims };
  }
  if (nowSeconds - claims.expiresAt <= expiredGraceSeconds) {
    return { state: "expired", claims };
  }
  return { state: "stale", claims };
}
