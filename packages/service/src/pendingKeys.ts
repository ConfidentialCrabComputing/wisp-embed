import { randomBytes } from "node:crypto";
import type { ApprovedKey, KeyDecisionRequest, PendingKey } from "@usewisp/embed-protocol/keyApproval";
import { keyPrefix, recordColumns, toRecord, verifierOf } from "./apiKeys.js";
import type { APIKeyRecord, APIKeyRow, CredentialKeys } from "./apiKeys.js";
import type { Queryable } from "./database.js";
import type { Keyring } from "./rootKey.js";

function toPendingKey(record: APIKeyRecord): PendingKey {
  return {
    keyID: record.keyID,
    name: record.name,
    assistantIDs: record.assistantIDs,
    createdByMember: record.createdByMember,
    createdAt: record.createdAt,
    pendingUntil: String(record.pendingUntil),
  };
}

async function unexpiredPendingRow(db: Queryable, organizationID: string, keyID: string, lock: string): Promise<APIKeyRow | undefined> {
  const { rows } = await db.query<APIKeyRow>(`SELECT ${recordColumns} FROM api_keys WHERE organization_id = $1 AND key_id = $2 AND pending_until > now() ${lock}`, [organizationID, keyID]);
  return rows[0];
}

export async function readPendingKey(db: Queryable, keyring: Keyring, organizationID: string, keyID: string): Promise<PendingKey | "apiKeyNotFound"> {
  const row = await unexpiredPendingRow(db, organizationID, keyID, "");
  if (!row) {
    return "apiKeyNotFound";
  }
  return toPendingKey(toRecord(keyring, organizationID, row));
}

function sameReach(stored: string[] | null, signed: string[] | null): boolean {
  if (stored === null || signed === null) {
    return stored === signed;
  }
  const left = [...stored].sort();
  const right = [...signed].sort();
  return left.length === right.length && left.every((assistantID, index) => assistantID === right[index]);
}

export type KeyDecision = ApprovedKey | "rejected" | "apiKeyNotFound" | "pendingKeyChanged";

/*
 * Applies the decision of the enrollment key holder on a pending key, inside
 * the transaction that checked their signature. The decision names the key's
 * name and reach as the holder saw them; a key that no longer matches is
 * refused, so the holder approves exactly what they read. Approval creates the
 * secret now, so it exists only in this answer.
 */
export async function decidePendingKey(db: Queryable, keys: CredentialKeys, organizationID: string, decision: KeyDecisionRequest): Promise<KeyDecision> {
  const row = await unexpiredPendingRow(db, organizationID, decision.keyID, "FOR UPDATE");
  if (!row) {
    return "apiKeyNotFound";
  }
  const record = toRecord(keys.keyring, organizationID, row);
  if (record.name !== decision.name || !sameReach(record.assistantIDs, decision.assistantIDs)) {
    return "pendingKeyChanged";
  }
  if (decision.decision === "reject") {
    await db.query("DELETE FROM api_keys WHERE organization_id = $1 AND key_id = $2", [organizationID, decision.keyID]);
    return "rejected";
  }
  const secret = randomBytes(32).toString("base64url");
  const verifier = verifierOf(keys.verifierKey, { keyID: record.keyID, organizationID, assistantIDs: record.assistantIDs }, secret);
  await db.query("UPDATE api_keys SET verifier = $3, pending_until = NULL WHERE organization_id = $1 AND key_id = $2", [organizationID, record.keyID, verifier]);
  return {
    keyID: record.keyID,
    name: record.name,
    assistantIDs: record.assistantIDs,
    createdByMember: record.createdByMember,
    createdAt: record.createdAt,
    key: `${keyPrefix}${record.keyID}_${secret}`,
  };
}
