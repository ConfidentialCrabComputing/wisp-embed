import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type pg from "pg";
import { insertedRow, inTransaction } from "./database.js";
import type { Queryable } from "./database.js";
import { apiKeyCreatorData, apiKeyNameData } from "./recordData.js";
import { lengthPrefixed } from "./rootKey.js";
import type { Keyring } from "./rootKey.js";
import { openText, sealText } from "./sealedBox.js";

export const verifierPurpose = "wisp-embed/api-key-verifier/v1";

const prefix = "wek_";
const keyIDLength = 22;
const secretLength = 43;
const keyIDPattern = new RegExp(`^[A-Za-z0-9_-]{${keyIDLength}}$`);

export interface APIKeyPrincipal {
  credential: "apiKey";
  organizationID: string;
  keyID: string;
  assistantIDs: string[] | null;
}

export interface MemberPrincipal {
  credential: "member";
  organizationID: string;
  assistantIDs: null;
  userID: string;
}

export type Principal = APIKeyPrincipal | MemberPrincipal;

interface APIKeyRecord {
  keyID: string;
  name: string;
  assistantIDs: string[] | null;
  createdByMember: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface CredentialKeys {
  verifierKey: Buffer;
  keyring: Keyring;
}

export interface CreatedAPIKey extends APIKeyRecord {
  key: string;
}

interface APIKeyRow {
  key_id: string;
  name: Buffer;
  assistant_ids: string[] | null;
  created_by_member: Buffer | null;
  created_at: Date;
  last_used_at: Date | null;
}

const recordColumns = "key_id, name, assistant_ids::text[] AS assistant_ids, created_by_member, created_at, last_used_at";

function toRecord(keyring: Keyring, organizationID: string, row: APIKeyRow): APIKeyRecord {
  const key = keyring.organizationKey(organizationID);
  let createdByMember: string | null = null;
  if (row.created_by_member) {
    createdByMember = openText(key, row.created_by_member, apiKeyCreatorData(organizationID, row.key_id));
  }
  return {
    keyID: row.key_id,
    name: openText(key, row.name, apiKeyNameData(organizationID, row.key_id)),
    assistantIDs: row.assistant_ids,
    createdByMember,
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at?.toISOString() ?? null,
  };
}

export function isKeyID(value: string): boolean {
  return keyIDPattern.test(value);
}

export function verifierOf(verifierKey: Buffer, binding: Omit<APIKeyPrincipal, "credential">, secret: string): Buffer {
  let reach = ["all"];
  if (binding.assistantIDs !== null) {
    reach = ["some", String(binding.assistantIDs.length), ...[...binding.assistantIDs].sort()];
  }
  const hmac = createHmac("sha256", verifierKey);
  for (const field of [binding.keyID, binding.organizationID, ...reach, secret]) {
    hmac.update(lengthPrefixed([field]));
  }
  return hmac.digest();
}

export function parseKey(presented: string): { keyID: string; secret: string } | undefined {
  const separator = prefix.length + keyIDLength;
  if (presented.length !== separator + 1 + secretLength || !presented.startsWith(prefix) || presented[separator] !== "_") {
    return undefined;
  }
  const keyID = presented.slice(prefix.length, separator);
  if (!isKeyID(keyID)) {
    return undefined;
  }
  return { keyID, secret: presented.slice(separator + 1) };
}

export async function createAPIKey(
  db: Queryable,
  keys: CredentialKeys,
  request: { organizationID: string; name: string; assistantIDs: string[] | null; createdByMember?: string },
): Promise<CreatedAPIKey> {
  const { verifierKey, keyring } = keys;
  const keyID = randomBytes(16).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  const verifier = verifierOf(verifierKey, { keyID, organizationID: request.organizationID, assistantIDs: request.assistantIDs }, secret);
  const organizationKey = keyring.organizationKey(request.organizationID);
  let creator: Buffer | null = null;
  if (request.createdByMember !== undefined) {
    creator = sealText(organizationKey, request.createdByMember, apiKeyCreatorData(request.organizationID, keyID));
  }
  const result = await db.query<APIKeyRow>(
    `INSERT INTO api_keys (key_id, organization_id, name, assistant_ids, verifier, created_by_member) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${recordColumns}`,
    [keyID, request.organizationID, sealText(organizationKey, request.name, apiKeyNameData(request.organizationID, keyID)), request.assistantIDs, verifier, creator],
  );
  return { ...toRecord(keyring, request.organizationID, insertedRow(result)), key: `${prefix}${keyID}_${secret}` };
}

export async function keyExists(db: Queryable, organizationID: string, keyID: string): Promise<boolean> {
  const { rowCount } = await db.query("SELECT 1 FROM api_keys WHERE organization_id = $1 AND key_id = $2", [organizationID, keyID]);
  return rowCount === 1;
}

export interface EnrollmentKey {
  publicKey: Buffer;
  binding: Buffer;
}

export type KeyCreation = CreatedAPIKey | "unauthenticated" | "memberKeyCreationDisabled";

/*
 * Creates a key for a caller that holds a full-access key, or for a Member
 * while the Organization allows Members to create keys. The Organization row
 * is locked first, so a rotation that revokes the caller's key, or a change
 * of the Member setting, either commits before this check, which then
 * refuses, or waits for the key created here.
 */
export async function createAPIKeyFor(
  pool: pg.Pool,
  keys: CredentialKeys,
  caller: Principal,
  request: { organizationID: string; name: string; assistantIDs: string[] | null },
): Promise<KeyCreation> {
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query<{ member_key_creation: boolean }>("SELECT member_key_creation FROM organizations WHERE organization_id = $1 FOR KEY SHARE", [request.organizationID]);
    if (caller.credential === "member") {
      if (!rows[0]?.member_key_creation) {
        return "memberKeyCreationDisabled";
      }
      return createAPIKey(client, keys, { ...request, createdByMember: caller.userID });
    }
    const callerRows = await client.query<{ created_by_member: Buffer | null }>("SELECT created_by_member FROM api_keys WHERE organization_id = $1 AND key_id = $2", [
      request.organizationID,
      caller.keyID,
    ]);
    const callerRow = callerRows.rows[0];
    if (!callerRow) {
      return "unauthenticated";
    }
    if (callerRow.created_by_member) {
      const createdByMember = openText(keys.keyring.organizationKey(request.organizationID), callerRow.created_by_member, apiKeyCreatorData(request.organizationID, caller.keyID));
      return createAPIKey(client, keys, { ...request, createdByMember });
    }
    return createAPIKey(client, keys, request);
  });
}

/*
 * Changes Member key creation for a caller that holds a full-access key,
 * under the Organization row lock that every key creation also takes. With
 * revokeOtherKeys, every other key of the Organization is deleted in the same
 * transaction, so no key a Member created can turn the setting on again. With
 * an enrollment key, the enrollment public key is replaced in that transaction
 * too, so a key pair a Member set cannot enroll after the close.
 */
export async function setMemberKeyCreation(
  pool: pg.Pool,
  caller: APIKeyPrincipal,
  change: { enabled: boolean; revokeOtherKeys: boolean; enrollmentKey?: EnrollmentKey },
): Promise<boolean> {
  return inTransaction(pool, async (client) => {
    await client.query("SELECT 1 FROM organizations WHERE organization_id = $1 FOR UPDATE", [caller.organizationID]);
    if (!(await keyExists(client, caller.organizationID, caller.keyID))) {
      return false;
    }
    await client.query("UPDATE organizations SET member_key_creation = $2 WHERE organization_id = $1", [caller.organizationID, change.enabled]);
    if (change.enrollmentKey) {
      await client.query("UPDATE organizations SET enrollment_public_key = $2, enrollment_binding = $3 WHERE organization_id = $1", [
        caller.organizationID,
        change.enrollmentKey.publicKey,
        change.enrollmentKey.binding,
      ]);
    }
    if (change.revokeOtherKeys) {
      await client.query("DELETE FROM api_keys WHERE organization_id = $1 AND key_id <> $2", [caller.organizationID, caller.keyID]);
    }
    return true;
  });
}

export async function authenticate(db: Queryable, verifierKey: Buffer, presented: string): Promise<APIKeyPrincipal | undefined> {
  const parsed = parseKey(presented);
  if (!parsed) {
    return undefined;
  }
  const { rows } = await db.query<{ organization_id: string; assistant_ids: string[] | null; verifier: Buffer }>(
    "SELECT organization_id, assistant_ids::text[] AS assistant_ids, verifier FROM api_keys WHERE key_id = $1",
    [parsed.keyID],
  );
  const row = rows[0];
  if (!row) {
    return undefined;
  }
  const principal: APIKeyPrincipal = { credential: "apiKey", organizationID: row.organization_id, keyID: parsed.keyID, assistantIDs: row.assistant_ids };
  const expected = verifierOf(verifierKey, principal, parsed.secret);
  if (row.verifier.length !== expected.length || !timingSafeEqual(row.verifier, expected)) {
    return undefined;
  }
  return principal;
}

export async function recordUse(db: Queryable, principal: APIKeyPrincipal): Promise<boolean> {
  const { rowCount } = await db.query("UPDATE api_keys SET last_used_at = now() WHERE key_id = $1 AND organization_id = $2", [principal.keyID, principal.organizationID]);
  return rowCount === 1;
}

export async function listAPIKeys(db: Queryable, keyring: Keyring, organizationID: string): Promise<APIKeyRecord[]> {
  const { rows } = await db.query<APIKeyRow>(`SELECT ${recordColumns} FROM api_keys WHERE organization_id = $1 ORDER BY created_at, key_id`, [organizationID]);
  return rows.map((row) => toRecord(keyring, organizationID, row));
}

export type Revocation = "revoked" | "apiKeyNotFound" | "lastFullAccessKey";

/*
 * Revokes a key unless it is the Organization's last key that reaches every
 * Assistant. The Organization row is locked first, so two revocations of the
 * last two such keys cannot both pass the check.
 */
export async function revokeAPIKey(pool: pg.Pool, organizationID: string, keyID: string): Promise<Revocation> {
  return inTransaction(pool, async (client) => {
    await client.query("SELECT 1 FROM organizations WHERE organization_id = $1 FOR UPDATE", [organizationID]);
    const { rows } = await client.query<{ full_access: boolean; other_full_access_keys: number }>(
      `SELECT assistant_ids IS NULL AS full_access,
              (SELECT count(*)::int FROM api_keys WHERE organization_id = $1 AND key_id <> $2 AND assistant_ids IS NULL) AS other_full_access_keys
         FROM api_keys WHERE organization_id = $1 AND key_id = $2`,
      [organizationID, keyID],
    );
    const [row] = rows;
    if (!row) {
      return "apiKeyNotFound";
    }
    if (row.full_access && row.other_full_access_keys === 0) {
      return "lastFullAccessKey";
    }
    await client.query("DELETE FROM api_keys WHERE organization_id = $1 AND key_id = $2", [organizationID, keyID]);
    return "revoked";
  });
}
