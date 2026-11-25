import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type pg from "pg";
import { insertedRow, inTransaction } from "./database.js";
import type { Queryable } from "./database.js";
import { apiKeyNameData } from "./recordData.js";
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
}

export type Principal = APIKeyPrincipal | MemberPrincipal;

interface APIKeyRecord {
  keyID: string;
  name: string;
  assistantIDs: string[] | null;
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
  created_at: Date;
  last_used_at: Date | null;
}

const recordColumns = "key_id, name, assistant_ids::text[] AS assistant_ids, created_at, last_used_at";

function toRecord(keyring: Keyring, organizationID: string, row: APIKeyRow): APIKeyRecord {
  return {
    keyID: row.key_id,
    name: openText(keyring.organizationKey(organizationID), row.name, apiKeyNameData(organizationID, row.key_id)),
    assistantIDs: row.assistant_ids,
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
  request: { organizationID: string; name: string; assistantIDs: string[] | null },
): Promise<CreatedAPIKey> {
  const { verifierKey, keyring } = keys;
  const keyID = randomBytes(16).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  const verifier = verifierOf(verifierKey, { keyID, organizationID: request.organizationID, assistantIDs: request.assistantIDs }, secret);
  const result = await db.query<APIKeyRow>(
    `INSERT INTO api_keys (key_id, organization_id, name, assistant_ids, verifier) VALUES ($1, $2, $3, $4, $5) RETURNING ${recordColumns}`,
    [keyID, request.organizationID, sealText(keyring.organizationKey(request.organizationID), request.name, apiKeyNameData(request.organizationID, keyID)), request.assistantIDs, verifier],
  );
  return { ...toRecord(keyring, request.organizationID, insertedRow(result)), key: `${prefix}${keyID}_${secret}` };
}

export async function keyExists(db: Queryable, organizationID: string, keyID: string): Promise<boolean> {
  const { rowCount } = await db.query("SELECT 1 FROM api_keys WHERE organization_id = $1 AND key_id = $2", [organizationID, keyID]);
  return rowCount === 1;
}

/*
 * Creates a key for a caller that holds a full-access key. The Organization
 * row is locked first, so a rotation that revokes the caller's key either
 * commits before this check, which then refuses, or waits and also revokes
 * the key created here.
 */
export async function createAPIKeyFor(
  pool: pg.Pool,
  keys: CredentialKeys,
  callerKeyID: string,
  request: { organizationID: string; name: string; assistantIDs: string[] | null },
): Promise<CreatedAPIKey | undefined> {
  return inTransaction(pool, async (client) => {
    await client.query("SELECT 1 FROM organizations WHERE organization_id = $1 FOR KEY SHARE", [request.organizationID]);
    if (!(await keyExists(client, request.organizationID, callerKeyID))) {
      return undefined;
    }
    return createAPIKey(client, keys, request);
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
