import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { maxBackOfficeKeys } from "@usewisp/embed-protocol/backOfficeKey";
import type { BackOfficeKey, BackOfficeKeyRequest, StaffPass } from "@usewisp/embed-protocol/backOfficeKey";
import { readAssistant } from "./assistants.js";
import type { Scope } from "./assistants.js";
import { insertedRow } from "./database.js";
import type { Queryable } from "./database.js";
import { backOfficeKeyNameData } from "./recordData.js";
import { lengthPrefixed } from "./rootKey.js";
import type { Keyring } from "./rootKey.js";
import { openText, sealText } from "./sealedBox.js";

interface KeyRow {
  key_id: string;
  organization_id: string;
  assistant_id: string;
  public_key: Buffer;
  binding: Buffer;
  name: Buffer;
  created_at: Date;
  last_used_at: Date | null;
}

export interface BackOfficeKeyDependencies {
  keyring: Keyring;
  enrollmentBindingKey: Buffer;
}

export interface VerifiedBackOfficeKey {
  organizationID: string;
  assistantID: string;
  publicKey: Buffer;
}

const columns = "key_id, organization_id, assistant_id, public_key, binding, name, created_at, last_used_at";
const inScope = "organization_id = $1 AND ($2::uuid[] IS NULL OR assistant_id = ANY($2::uuid[]))";
export const backOfficeKeyConstraint = "back_office_keys_organization_id_public_key_key";

function bindingOf(bindingKey: Buffer, key: { keyID: string; organizationID: string; assistantID: string; publicKey: Buffer }): Buffer {
  return createHmac("sha256", bindingKey).update(lengthPrefixed(["back-office-key", "v1", key.keyID, key.organizationID, key.assistantID, key.publicKey])).digest();
}

function toBackOfficeKey(keyring: Keyring, row: KeyRow): BackOfficeKey {
  return {
    keyID: row.key_id,
    assistantID: row.assistant_id,
    name: openText(keyring.organizationKey(row.organization_id), row.name, backOfficeKeyNameData(row.organization_id, row.key_id)),
    publicKey: row.public_key.toString("base64url"),
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at?.toISOString() ?? null,
  };
}

export type Registration = BackOfficeKey | "assistantNotFound" | "noBackendAssistant" | "promptVariablesDeclared" | "tooManyBackOfficeKeys";

/*
 * Registers the public key of a back office for one Assistant, inside the
 * transaction that checked the approval signature. The row is bound with a
 * key that the database does not hold, so a key written straight into the
 * table signs nothing.
 */
export async function registerBackOfficeKey(db: Queryable, dependencies: BackOfficeKeyDependencies, request: Pick<BackOfficeKeyRequest, "organizationID" | "assistantID" | "name" | "publicKey">): Promise<Registration> {
  const { organizationID, assistantID } = request;
  const { keyring } = dependencies;
  const assistant = await readAssistant(db, keyring, { organizationID, assistantIDs: null }, assistantID);
  if (!assistant) {
    return "assistantNotFound";
  }
  if (assistant.document.access !== "endUser") {
    return "noBackendAssistant";
  }
  if (assistant.document.prompt.variables.length > 0) {
    return "promptVariablesDeclared";
  }
  const counted = await db.query<{ count: number }>("SELECT count(*)::int AS count FROM back_office_keys WHERE organization_id = $1", [organizationID]);
  if (insertedRow(counted).count >= maxBackOfficeKeys) {
    return "tooManyBackOfficeKeys";
  }
  const keyID = randomUUID();
  const publicKey = Buffer.from(request.publicKey, "base64url");
  const binding = bindingOf(dependencies.enrollmentBindingKey, { keyID, organizationID, assistantID, publicKey });
  const name = sealText(keyring.organizationKey(organizationID), request.name, backOfficeKeyNameData(organizationID, keyID));
  const result = await db.query<KeyRow>(`INSERT INTO back_office_keys (key_id, organization_id, assistant_id, public_key, binding, name) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${columns}`, [keyID, organizationID, assistantID, publicKey, binding, name]);
  return toBackOfficeKey(keyring, insertedRow(result));
}

export async function listBackOfficeKeys(db: Queryable, keyring: Keyring, scope: Scope): Promise<BackOfficeKey[]> {
  const { rows } = await db.query<KeyRow>(`SELECT ${columns} FROM back_office_keys WHERE ${inScope} ORDER BY created_at, key_id`, [scope.organizationID, scope.assistantIDs]);
  return rows.map((row) => toBackOfficeKey(keyring, row));
}

export async function deleteBackOfficeKey(db: Queryable, scope: Scope, keyID: string): Promise<boolean> {
  const { rowCount } = await db.query(`DELETE FROM back_office_keys WHERE ${inScope} AND key_id = $3`, [scope.organizationID, scope.assistantIDs, keyID]);
  return rowCount === 1;
}

/*
 * Reads a key and holds its row to the end of the transaction, so revoking
 * it waits for a token being minted and no token is minted after it. The
 * Organization is held first, as a rotation of its keys does, so that the
 * two never wait for each other.
 */
export async function lockVerifiedBackOfficeKey(db: Queryable, bindingKey: Buffer, keyID: string): Promise<VerifiedBackOfficeKey | undefined> {
  await db.query("SELECT 1 FROM organizations WHERE organization_id = (SELECT organization_id FROM back_office_keys WHERE key_id = $1) FOR KEY SHARE", [keyID]);
  const { rows } = await db.query<KeyRow>(`SELECT ${columns} FROM back_office_keys WHERE key_id = $1 FOR NO KEY UPDATE`, [keyID]);
  const row = rows[0];
  if (!row) {
    return undefined;
  }
  const key = { keyID: row.key_id, organizationID: row.organization_id, assistantID: row.assistant_id, publicKey: row.public_key };
  const expected = bindingOf(bindingKey, key);
  if (row.binding.length !== expected.length || !timingSafeEqual(row.binding, expected)) {
    return undefined;
  }
  return key;
}

/** Records the use of a pass, once. False when it was already traded; the retention sweep prunes the record after the pass has expired. */
export async function spendStaffPass(db: Queryable, organizationID: string, pass: Pick<StaffPass, "keyID" | "passID">): Promise<boolean> {
  const spent = await db.query("INSERT INTO enrollment_requests (request_id, organization_id) VALUES ($1, $2) ON CONFLICT (request_id) DO NOTHING", [Buffer.from(pass.passID, "base64url"), organizationID]);
  await db.query("UPDATE back_office_keys SET last_used_at = now() WHERE key_id = $1", [pass.keyID]);
  return spent.rowCount === 1;
}
