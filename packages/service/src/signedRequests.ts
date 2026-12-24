import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { createHmac, createPublicKey, generateKeyPairSync, timingSafeEqual, verify } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import type { KeyObject } from "node:crypto";
import { enrollmentPublicKeySchema, isWithinEnrollmentWindow } from "@usewisp/embed-protocol/enrollment";
import type { PasskeyAssertion } from "@usewisp/embed-protocol/enrollment";
import type pg from "pg";
import { inTransaction } from "./database.js";
import { recordPasskeyUse } from "./passkeyStore.js";
import type { PasskeySettings } from "./passkeyStore.js";
import { passkeyStillValid, verifyPasskeyRequest } from "./passkeyVerification.js";
import { lengthPrefixed } from "./rootKey.js";

export type Signer = "enrollment" | "recovery";

export type SignedRequest = {
  organizationID: string;
  requestID: string;
  timestamp: number;
} & ({ signature: string } | { passkey: PasskeyAssertion });

export function requestIDBytes(request: SignedRequest): Bytes {
  return Uint8Array.from(Buffer.from(request.requestID, "base64url"));
}

export type SignedRefusal = "unauthenticated" | "requestReplayed" | "organizationPendingApproval";

export type SignedOutcome<T> = T | SignedRefusal;

const signedRefusals: readonly unknown[] = ["unauthenticated", "requestReplayed", "organizationPendingApproval"];

export function isSignedRefusal<T>(outcome: T | SignedRefusal): outcome is SignedRefusal {
  return signedRefusals.includes(outcome);
}


interface SignerKeyRow {
  publicKey: Buffer | null;
  binding: Buffer | null;
}

const signerColumns: Record<Signer, string> = {
  enrollment:
    'enrollment_public_key AS "publicKey", enrollment_binding AS "binding"',
  recovery: 'recovery_public_key AS "publicKey", recovery_binding AS "binding"',
};

const bindingLabels: Record<Signer, string> = {
  enrollment: "ed25519",
  recovery: "ed25519-recovery",
};

export function signerBinding(
  bindingKey: Buffer,
  signer: Signer,
  organizationID: string,
  publicKey: Buffer,
): Buffer {
  return createHmac("sha256", bindingKey)
    .update(
      lengthPrefixed([bindingLabels[signer], "v1", organizationID, publicKey]),
    )
    .digest();
}

export function enrollmentBinding(
  bindingKey: Buffer,
  organizationID: string,
  publicKey: Buffer,
): Buffer {
  return signerBinding(bindingKey, "enrollment", organizationID, publicKey);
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

export function signatureVerifies(publicKey: Buffer, message: Uint8Array, signature: string): boolean {
  const key = importPublicKey(publicKey);
  return key !== undefined && verify(null, message, key, Buffer.from(signature, "base64url"));
}

const absentKey = generateKeyPairSync("ed25519").publicKey;
const absentRow: { publicKey: Buffer; binding: Buffer } = {
  publicKey: Buffer.from(
    String(absentKey.export({ format: "jwk" }).x),
    "base64url",
  ),
  binding: Buffer.alloc(32),
};

/**
 * The bound public key of the signer, or undefined. An Organization without
 * that key goes through the same binding check and key import on a throwaway
 * key, so the time taken does not tell them apart.
 */
function boundPublicKey(
  bindingKey: Buffer,
  signer: Signer,
  organizationID: string,
  row: SignerKeyRow | undefined,
): KeyObject | undefined {
  let candidate = absentRow;
  if (row?.publicKey && row.binding) {
    candidate = { publicKey: row.publicKey, binding: row.binding };
  }
  const expected = signerBinding(
    bindingKey,
    signer,
    organizationID,
    candidate.publicKey,
  );
  const bound =
    candidate.binding.length === expected.length &&
    timingSafeEqual(candidate.binding, expected);
  const publicKey = importPublicKey(candidate.publicKey);
  if (candidate === absentRow || !bound) {
    return undefined;
  }
  return publicKey;
}

export interface SignedWork {
  request: SignedRequest;
  signer: Signer | "operational";
  message: Bytes;
  lock: "FOR UPDATE" | "FOR NO KEY UPDATE";
  allowPending?: true;
  /** Accepts the first enrollment key of an Organization that a passkey owns, for the minutes of its setup. */
  allowSetupKey?: true;
  passkeys?: PasskeySettings;
}

const setupMinutes = 15;

/*
 * Locks the Organization row to the commit, checks again under the lock that
 * the signer is still valid, refuses a pending Organization unless
 * allowPending is set, records the request ID once, then runs the work. While
 * a passkey owns the Organization, no key signs for it: the browser that made
 * the keys gave them to nobody, so whoever still has them is not the owner.
 */
async function underLock<T>(
  pool: pg.Pool,
  signed: SignedWork,
  stillValid: (client: pg.PoolClient) => Promise<boolean>,
  run: (client: pg.PoolClient) => Promise<T>,
): Promise<SignedOutcome<T>> {
  const { organizationID, requestID } = signed.request;
  return inTransaction(pool, async (client) => {
    const locked = await client.query<{ approved: boolean; passkeyOwned: boolean; inSetup: boolean }>(
      `SELECT approved_at IS NOT NULL AS "approved", passkey_owned AS "passkeyOwned",
              coalesce(approved_at > now() - make_interval(mins => $2), false) AS "inSetup"
         FROM organizations WHERE organization_id = $1 ${signed.lock}`,
      [organizationID, setupMinutes],
    );
    if (!locked.rows[0] || !(await stillValid(client))) {
      return "unauthenticated";
    }
    const { passkeyOwned, inSetup } = locked.rows[0];
    if (passkeyOwned && !("passkey" in signed.request) && !(signed.allowSetupKey && inSetup)) {
      return "unauthenticated";
    }
    if (!locked.rows[0].approved && !signed.allowPending) {
      return "organizationPendingApproval";
    }
    const recorded = await client.query(
      "INSERT INTO enrollment_requests (request_id, organization_id) VALUES ($1, $2) ON CONFLICT (request_id) DO NOTHING RETURNING request_id",
      [Buffer.from(requestID, "base64url"), organizationID],
    );
    if (recorded.rowCount !== 1) {
      return "requestReplayed";
    }
    return run(client);
  });
}

/*
 * Runs work for a request signed by the enrollment key, the recovery key, or,
 * where the signer is "operational", the enrollment key or a passkey. The
 * signature is checked first without a lock, so an unauthenticated request
 * locks nothing, and an Organization without the key is checked against a
 * throwaway key, so the answer time does not tell which Organizations exist.
 * Under the row lock the bound key is read again: a request signed with a key
 * that a rotation replaced in the meantime is refused. A request ID is
 * accepted only within 300 seconds of its timestamp and recorded once, so a
 * row older than fifteen minutes can never stop a replay: the retention sweep
 * prunes it. A pending Organization is refused, except where allowPending is
 * set, so its keys stay as the Operator compared them.
 */
export async function withSignedRequest<T>(
  pool: pg.Pool,
  bindingKey: Buffer,
  signed: SignedWork,
  run: (client: pg.PoolClient) => Promise<T>,
): Promise<SignedOutcome<T>> {
  const { request } = signed;
  if (
    !isWithinEnrollmentWindow(request.timestamp, Math.floor(Date.now() / 1000))
  ) {
    return "unauthenticated";
  }
  if ("passkey" in request) {
    return withPasskeyRequest(pool, signed, request.passkey, run);
  }
  let signer: Signer = "enrollment";
  if (signed.signer === "recovery") {
    signer = "recovery";
  }
  const { organizationID } = request;
  const columns = signerColumns[signer];
  const { rows } = await pool.query<SignerKeyRow>(
    `SELECT ${columns} FROM organizations WHERE organization_id = $1`,
    [organizationID],
  );
  const verifiedKey = rows[0]?.publicKey;
  const publicKey = boundPublicKey(bindingKey, signer, organizationID, rows[0]);
  const signatureValid = verify(
    null,
    signed.message,
    publicKey ?? absentKey,
    Buffer.from(request.signature, "base64url"),
  );
  if (!verifiedKey || !publicKey || !signatureValid) {
    return "unauthenticated";
  }
  return underLock(pool, signed, async (client) => {
    const locked = await client.query<SignerKeyRow>(
      `SELECT ${columns} FROM organizations WHERE organization_id = $1`,
      [organizationID],
    );
    const lockedKey = locked.rows[0]?.publicKey;
    return Boolean(
      lockedKey &&
        lockedKey.equals(verifiedKey) &&
        boundPublicKey(bindingKey, signer, organizationID, locked.rows[0]),
    );
  }, run);
}

async function withPasskeyRequest<T>(
  pool: pg.Pool,
  signed: SignedWork,
  passkey: PasskeyAssertion,
  run: (client: pg.PoolClient) => Promise<T>,
): Promise<SignedOutcome<T>> {
  const settings = signed.passkeys;
  const { organizationID } = signed.request;
  if (signed.signer !== "operational" || !settings) {
    return "unauthenticated";
  }
  const verified = await verifyPasskeyRequest(pool, settings, organizationID, passkey, signed.message);
  if (!verified) {
    return "unauthenticated";
  }
  return underLock(
    pool,
    signed,
    (client) => passkeyStillValid(client, settings, organizationID, verified),
    async (client) => {
      await recordPasskeyUse(client, organizationID, verified.credentialID, verified);
      return run(client);
    },
  );
}
