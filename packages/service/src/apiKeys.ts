import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { maxPendingKeys, pendingKeyLifetimeSeconds } from "@usewisp/embed-protocol/keyApproval";
import type pg from "pg";
import { insertedRow, inTransaction } from "./database.js";
import type { Queryable } from "./database.js";
import { apiKeyCreatorData, apiKeyNameData } from "./recordData.js";
import { lengthPrefixed } from "./rootKey.js";
import type { Keyring } from "./rootKey.js";
import { openText, sealText } from "./sealedBox.js";

export const verifierPurpose = "wisp-embed/api-key-verifier/v1";

export const keyPrefix = "wek_";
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

export interface APIKeyRecord {
  keyID: string;
  name: string;
  assistantIDs: string[] | null;
  createdByMember: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  state: "active" | "pending";
  pendingUntil: string | null;
}

export interface CredentialKeys {
  verifierKey: Buffer;
  keyring: Keyring;
}

export interface CreatedAPIKey extends APIKeyRecord {
  key: string;
}

export interface APIKeyRow {
  key_id: string;
  name: Buffer;
  assistant_ids: string[] | null;
  created_by_member: Buffer | null;
  created_at: Date;
  last_used_at: Date | null;
  pending_until: Date | null;
}

export const recordColumns = "key_id, name, assistant_ids::text[] AS assistant_ids, created_by_member, created_at, last_used_at, pending_until";
const unexpired = "(pending_until IS NULL OR pending_until > now())";

export function toRecord(keyring: Keyring, organizationID: string, row: APIKeyRow): APIKeyRecord {
  const key = keyring.organizationKey(organizationID);
  let createdByMember: string | null = null;
  if (row.created_by_member) {
    createdByMember = openText(key, row.created_by_member, apiKeyCreatorData(organizationID, row.key_id));
  }
  let state: APIKeyRecord["state"] = "active";
  if (row.pending_until) {
    state = "pending";
  }
  return {
    keyID: row.key_id,
    name: openText(key, row.name, apiKeyNameData(organizationID, row.key_id)),
    assistantIDs: row.assistant_ids,
    createdByMember,
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at?.toISOString() ?? null,
    state,
    pendingUntil: row.pending_until?.toISOString() ?? null,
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
  const separator = keyPrefix.length + keyIDLength;
  if (presented.length !== separator + 1 + secretLength || !presented.startsWith(keyPrefix) || presented[separator] !== "_") {
    return undefined;
  }
  const keyID = presented.slice(keyPrefix.length, separator);
  if (!isKeyID(keyID)) {
    return undefined;
  }
  return { keyID, secret: presented.slice(separator + 1) };
}

export async function createAPIKey(
  db: Queryable,
  keys: CredentialKeys,
  request: { organizationID: string; name: string; assistantIDs: string[] | null; createdByMember?: string },
  secret = randomBytes(32).toString("base64url"),
): Promise<CreatedAPIKey> {
  const { verifierKey, keyring } = keys;
  const keyID = randomBytes(16).toString("base64url");
  const verifier = verifierOf(verifierKey, { keyID, organizationID: request.organizationID, assistantIDs: request.assistantIDs }, secret);
  const organizationKey = keyring.organizationKey(request.organizationID);
  const creator = sealedCreator(keys, request.organizationID, keyID, request.createdByMember);
  const result = await db.query<APIKeyRow>(
    `INSERT INTO api_keys (key_id, organization_id, name, assistant_ids, verifier, created_by_member) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${recordColumns}`,
    [keyID, request.organizationID, sealText(organizationKey, request.name, apiKeyNameData(request.organizationID, keyID)), request.assistantIDs, verifier, creator],
  );
  return { ...toRecord(keyring, request.organizationID, insertedRow(result)), key: `${keyPrefix}${keyID}_${secret}` };
}

export type KeyCreation = CreatedAPIKey | APIKeyRecord | "unauthenticated" | "tooManyPendingKeys";

function sealedCreator(keys: CredentialKeys, organizationID: string, keyID: string, createdByMember: string | undefined): Buffer | null {
  if (createdByMember === undefined) {
    return null;
  }
  return sealText(keys.keyring.organizationKey(organizationID), createdByMember, apiKeyCreatorData(organizationID, keyID));
}

async function requestPendingKey(
  db: Queryable,
  keys: CredentialKeys,
  request: { organizationID: string; name: string; assistantIDs: string[] | null; createdByMember: string },
): Promise<APIKeyRecord | "tooManyPendingKeys"> {
  const { organizationID } = request;
  const { rows } = await db.query<{ count: number }>("SELECT count(*)::int AS count FROM api_keys WHERE organization_id = $1 AND pending_until > now()", [organizationID]);
  if ((rows[0]?.count ?? 0) >= maxPendingKeys) {
    return "tooManyPendingKeys";
  }
  const keyID = randomBytes(16).toString("base64url");
  const name = sealText(keys.keyring.organizationKey(organizationID), request.name, apiKeyNameData(organizationID, keyID));
  const result = await db.query<APIKeyRow>(
    `INSERT INTO api_keys (key_id, organization_id, name, assistant_ids, verifier, created_by_member, pending_until) VALUES ($1, $2, $3, $4, NULL, $5, now() + make_interval(secs => $6)) RETURNING ${recordColumns}`,
    [keyID, organizationID, name, request.assistantIDs, sealedCreator(keys, organizationID, keyID, request.createdByMember), pendingKeyLifetimeSeconds],
  );
  return toRecord(keys.keyring, organizationID, insertedRow(result));
}

/*
 * Creates an active key for a caller that holds a full-access key, or a
 * pending key with no secret for a Member: only the holder of the enrollment
 * key activates it. The Organization row is locked first, so a rotation that
 * revokes every key either commits before this check, which then refuses, or
 * waits for the key created here. A Member's request takes the stronger lock,
 * so two requests cannot both count under the pending-key limit. A key created with a key a Member requested
 * takes that Member as its creator.
 */
export async function createAPIKeyFor(
  pool: pg.Pool,
  keys: CredentialKeys,
  caller: Principal,
  request: { organizationID: string; name: string; assistantIDs: string[] | null },
): Promise<KeyCreation> {
  return inTransaction(pool, async (client) => {
    if (caller.credential === "member") {
      await client.query("SELECT 1 FROM organizations WHERE organization_id = $1 FOR NO KEY UPDATE", [request.organizationID]);
      return requestPendingKey(client, keys, { ...request, createdByMember: caller.userID });
    }
    await client.query("SELECT 1 FROM organizations WHERE organization_id = $1 FOR KEY SHARE", [request.organizationID]);
    const callerRows = await client.query<{ created_by_member: Buffer | null }>("SELECT created_by_member FROM api_keys WHERE organization_id = $1 AND key_id = $2 AND verifier IS NOT NULL", [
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

export type APIKeyAuthentication = APIKeyPrincipal | "organizationPendingApproval" | undefined;

export async function authenticate(db: Queryable, verifierKey: Buffer, presented: string): Promise<APIKeyAuthentication> {
  const parsed = parseKey(presented);
  if (!parsed) {
    return undefined;
  }
  const { rows } = await db.query<{ organization_id: string; assistant_ids: string[] | null; verifier: Buffer; approved: boolean }>(
    `SELECT k.organization_id, k.assistant_ids::text[] AS assistant_ids, k.verifier, o.approved_at IS NOT NULL AS approved
       FROM api_keys k JOIN organizations o USING (organization_id) WHERE k.key_id = $1 AND k.verifier IS NOT NULL`,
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
  if (!row.approved) {
    return "organizationPendingApproval";
  }
  return principal;
}

export async function recordUse(db: Queryable, principal: APIKeyPrincipal): Promise<boolean> {
  const { rowCount } = await db.query("UPDATE api_keys SET last_used_at = now() WHERE key_id = $1 AND organization_id = $2", [principal.keyID, principal.organizationID]);
  return rowCount === 1;
}

export async function listAPIKeys(db: Queryable, keyring: Keyring, organizationID: string): Promise<APIKeyRecord[]> {
  const { rows } = await db.query<APIKeyRow>(`SELECT ${recordColumns} FROM api_keys WHERE organization_id = $1 AND ${unexpired} ORDER BY created_at, key_id`, [organizationID]);
  return rows.map((row) => toRecord(keyring, organizationID, row));
}

export type Revocation = "revoked" | "apiKeyNotFound" | "lastFullAccessKey";

/*
 * Revokes a key unless it is the Organization's last active key that reaches
 * every Assistant. A pending key is always deleted. The Organization row is locked first, so two revocations of the
 * last two such keys cannot both pass the check.
 */
export async function revokeAPIKey(pool: pg.Pool, organizationID: string, keyID: string): Promise<Revocation> {
  return inTransaction(pool, async (client) => {
    await client.query("SELECT 1 FROM organizations WHERE organization_id = $1 FOR UPDATE", [organizationID]);
    const { rows } = await client.query<{ full_access: boolean; other_full_access_keys: number }>(
      `SELECT assistant_ids IS NULL AND verifier IS NOT NULL AS full_access,
              (SELECT count(*)::int FROM api_keys WHERE organization_id = $1 AND key_id <> $2 AND assistant_ids IS NULL AND verifier IS NOT NULL) AS other_full_access_keys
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

