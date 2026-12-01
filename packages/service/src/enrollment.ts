import { createHmac, createPublicKey, generateKeyPairSync, timingSafeEqual, verify } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import type { KeyObject } from "node:crypto";
import { enrolledKeyName, enrollmentMessage, enrollmentPublicKeySchema, isWithinEnrollmentWindow } from "@usewisp/embed-protocol/enrollment";
import type { EnrollmentRequest } from "@usewisp/embed-protocol/enrollment";
import type pg from "pg";
import { createAPIKey, keyExists } from "./apiKeys.js";
import type { CreatedAPIKey, CredentialKeys } from "./apiKeys.js";
import { inTransaction } from "./database.js";
import { lengthPrefixed } from "./rootKey.js";

export const enrollmentBindingPurpose = "wisp-embed/enrollment-key-binding/v1";

export interface EnrollmentKeys extends CredentialKeys {
  enrollmentBindingKey: Buffer;
}

export type Enrollment = { organizationID: string; apiKey: CreatedAPIKey } | "unauthenticated" | "enrollmentReplayed";

interface EnrollmentKeyRow {
  publicKey: Buffer | null;
  binding: Buffer | null;
}

const enrollmentKeyColumns = 'enrollment_public_key AS "publicKey", enrollment_binding AS "binding"';

export function enrollmentBinding(bindingKey: Buffer, organizationID: string, publicKey: Buffer): Buffer {
  return createHmac("sha256", bindingKey)
    .update(lengthPrefixed(["ed25519", "v1", organizationID, publicKey]))
    .digest();
}

/**
 * The public key as a Node key, or undefined when the 32 bytes are not a valid
 * Ed25519 point of large order: Node imports any 32 bytes, so the point is
 * decoded and checked first.
 */
function importPublicKey(publicKey: Buffer): KeyObject | undefined {
  try {
    const point = ed25519.ExtendedPoint.fromHex(publicKey.toString("hex"));
    point.assertValidity();
    if (point.isSmallOrder()) {
      return undefined;
    }
    return createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: publicKey.toString("base64url") },
      format: "jwk",
    });
  } catch {
    return undefined;
  }
}

export const enrollmentPublicKeyField = enrollmentPublicKeySchema
  .transform((value) => Buffer.from(value, "base64url"))
  .refine((publicKey) => importPublicKey(publicKey) !== undefined, {
    message: "Must be an Ed25519 public key",
  });

const unenrolledKey = generateKeyPairSync("ed25519").publicKey;
const unenrolledRow: { publicKey: Buffer; binding: Buffer } = { publicKey: Buffer.from(String(unenrolledKey.export({ format: "jwk" }).x), "base64url"), binding: Buffer.alloc(32) };

/**
 * The bound public key of an enrolled Organization, or undefined. An
 * Organization without a key goes through the same binding check and key
 * import on a throwaway key, so the time taken does not tell them apart.
 */
function boundPublicKey(bindingKey: Buffer, organizationID: string, row: EnrollmentKeyRow | undefined): KeyObject | undefined {
  let candidate = unenrolledRow;
  if (row?.publicKey && row.binding) {
    candidate = { publicKey: row.publicKey, binding: row.binding };
  }
  const expected = enrollmentBinding(bindingKey, organizationID, candidate.publicKey);
  const bound = candidate.binding.length === expected.length && timingSafeEqual(candidate.binding, expected);
  const publicKey = importPublicKey(candidate.publicKey);
  if (candidate === unenrolledRow || !bound) {
    return undefined;
  }
  return publicKey;
}

/*
 * Creates a full-access key for a signed enrollment request. The signature is
 * checked first without a lock, so an unauthenticated request locks nothing.
 * An Organization without a bound key is checked against a throwaway key, so
 * the answer time does not tell which Organizations exist.
 * The Organization row is then locked to the commit, and the bound public key
 * is read again under the lock: an enrollment signed with a key that a
 * rotation replaced in the meantime is refused. FOR NO KEY UPDATE orders the
 * enrollment with a rotation without holding back inserts that reference the
 * Organization. A request ID
 * is accepted only within 300 seconds of its timestamp, so a row older than
 * fifteen minutes can never stop a replay: the retention sweep prunes it.
 */
export async function enroll(pool: pg.Pool, keys: EnrollmentKeys, request: EnrollmentRequest): Promise<Enrollment> {
  if (!isWithinEnrollmentWindow(request.timestamp, Math.floor(Date.now() / 1000))) {
    return "unauthenticated";
  }
  const { organizationID } = request;
  const requestID = Buffer.from(request.requestID, "base64url");
  const message = enrollmentMessage(organizationID, new Uint8Array(requestID), request.timestamp, request.name ?? "");
  const { rows } = await pool.query<EnrollmentKeyRow>(`SELECT ${enrollmentKeyColumns} FROM organizations WHERE organization_id = $1`, [organizationID]);
  const verifiedKey = rows[0]?.publicKey;
  const publicKey = boundPublicKey(keys.enrollmentBindingKey, organizationID, rows[0]);
  const signatureValid = verify(null, message, publicKey ?? unenrolledKey, Buffer.from(request.signature, "base64url"));
  if (!verifiedKey || !publicKey || !signatureValid) {
    return "unauthenticated";
  }
  return inTransaction(pool, async (client) => {
    const locked = await client.query<EnrollmentKeyRow>(`SELECT ${enrollmentKeyColumns} FROM organizations WHERE organization_id = $1 FOR NO KEY UPDATE`, [organizationID]);
    const lockedKey = locked.rows[0]?.publicKey;
    if (!lockedKey || !lockedKey.equals(verifiedKey) || !boundPublicKey(keys.enrollmentBindingKey, organizationID, locked.rows[0])) {
      return "unauthenticated";
    }
    const recorded = await client.query("INSERT INTO enrollment_requests (request_id, organization_id) VALUES ($1, $2) ON CONFLICT (request_id) DO NOTHING RETURNING request_id", [
      requestID,
      organizationID,
    ]);
    if (recorded.rowCount !== 1) {
      return "enrollmentReplayed";
    }
    const apiKey = await createAPIKey(client, keys, {
      organizationID,
      name: enrolledKeyName(request.requestID, request.name),
      assistantIDs: null,
    });
    return { organizationID, apiKey };
  });
}

export interface Rotation {
  organizationID: string;
  callerKeyID: string;
  publicKey: Buffer;
  revokeOtherKeys: boolean;
}

/*
 * Replaces the enrollment public key and its binding under the Organization
 * row lock, after checking that the caller's key still exists, so a key
 * revoked while its request waited rotates nothing. With revokeOtherKeys,
 * every other key of the Organization is deleted in the same transaction:
 * a key enrolled or created before the lock is revoked, and one requested
 * after it sees the new public key or its caller gone.
 */
export async function replaceEnrollmentPublicKey(pool: pg.Pool, bindingKey: Buffer, rotation: Rotation): Promise<"rotated" | "unauthenticated"> {
  const { organizationID, callerKeyID, publicKey } = rotation;
  return inTransaction(pool, async (client) => {
    await client.query("SELECT 1 FROM organizations WHERE organization_id = $1 FOR UPDATE", [organizationID]);
    if (!(await keyExists(client, organizationID, callerKeyID))) {
      return "unauthenticated";
    }
    await client.query("UPDATE organizations SET enrollment_public_key = $2, enrollment_binding = $3 WHERE organization_id = $1", [
      organizationID,
      publicKey,
      enrollmentBinding(bindingKey, organizationID, publicKey),
    ]);
    if (rotation.revokeOtherKeys) {
      await client.query("DELETE FROM api_keys WHERE organization_id = $1 AND key_id <> $2", [organizationID, callerKeyID]);
    }
    return "rotated";
  });
}
