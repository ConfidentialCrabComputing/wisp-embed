import { createHmac } from "node:crypto";
import type { Passkey } from "@usewisp/embed-protocol/passkeys";
import type { Queryable } from "./database.js";
import { passkeyNameData } from "./recordData.js";
import { lengthPrefixed } from "./rootKey.js";
import type { Keyring } from "./rootKey.js";
import { openText, sealText } from "./sealedBox.js";

export const passkeyCredentialConstraint = "organization_passkeys_credential_id";

export interface PasskeySettings {
  rpID: string;
  origins: string[];
  bindingKey: Buffer;
}

export interface PasskeyRow {
  public_key: Buffer;
  binding: Buffer;
  transports: string[];
  backup_eligible: boolean;
  counter: string;
}

export interface NewPasskey {
  credentialID: Buffer;
  publicKey: Buffer;
  name: string;
  transports: string[];
  backupEligible: boolean;
  backedUp: boolean;
  counter: number;
}

export function passkeyBinding(settings: PasskeySettings, organizationID: string, credentialID: Buffer, publicKey: Buffer): Buffer {
  return createHmac("sha256", settings.bindingKey)
    .update(lengthPrefixed(["webauthn", "v1", settings.rpID, organizationID, credentialID, publicKey]))
    .digest();
}

export async function readPasskey(db: Queryable, organizationID: string, credentialID: Buffer): Promise<PasskeyRow | undefined> {
  const { rows } = await db.query<PasskeyRow>(
    "SELECT public_key, binding, transports, backup_eligible, counter FROM organization_passkeys WHERE organization_id = $1 AND credential_id = $2",
    [organizationID, credentialID],
  );
  return rows[0];
}

export async function countPasskeys(db: Queryable, organizationID: string): Promise<number> {
  const { rows } = await db.query<{ count: number }>("SELECT count(*)::int AS count FROM organization_passkeys WHERE organization_id = $1", [organizationID]);
  return rows[0]?.count ?? 0;
}

export async function insertPasskey(db: Queryable, keyring: Keyring, settings: PasskeySettings, organizationID: string, passkey: NewPasskey): Promise<void> {
  await db.query(
    `INSERT INTO organization_passkeys (organization_id, credential_id, public_key, binding, name, transports, backup_eligible, backed_up, counter)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      organizationID,
      passkey.credentialID,
      passkey.publicKey,
      passkeyBinding(settings, organizationID, passkey.credentialID, passkey.publicKey),
      sealText(keyring.organizationKey(organizationID), passkey.name, passkeyNameData(organizationID, passkey.credentialID)),
      passkey.transports,
      passkey.backupEligible,
      passkey.backedUp,
      passkey.counter,
    ],
  );
}

export async function recordPasskeyUse(db: Queryable, organizationID: string, credentialID: Buffer, use: { counter: number; backedUp: boolean }): Promise<void> {
  await db.query(
    "UPDATE organization_passkeys SET counter = $3, backed_up = $4, last_used_at = now() WHERE organization_id = $1 AND credential_id = $2",
    [organizationID, credentialID, use.counter, use.backedUp],
  );
}

export async function removePasskey(db: Queryable, organizationID: string, credentialID: Buffer): Promise<boolean> {
  const { rowCount } = await db.query("DELETE FROM organization_passkeys WHERE organization_id = $1 AND credential_id = $2", [organizationID, credentialID]);
  return rowCount === 1;
}

export async function removeAllPasskeys(db: Queryable, organizationID: string): Promise<void> {
  await db.query("DELETE FROM organization_passkeys WHERE organization_id = $1", [organizationID]);
}

export async function listPasskeys(db: Queryable, keyring: Keyring, organizationID: string): Promise<Passkey[]> {
  const { rows } = await db.query<{ credential_id: Buffer; name: Buffer; backed_up: boolean; created_at: Date; last_used_at: Date | null }>(
    "SELECT credential_id, name, backed_up, created_at, last_used_at FROM organization_passkeys WHERE organization_id = $1 ORDER BY created_at",
    [organizationID],
  );
  return rows.map((row) => ({
    credentialID: row.credential_id.toString("base64url"),
    name: openText(keyring.organizationKey(organizationID), row.name, passkeyNameData(organizationID, row.credential_id)),
    backedUp: row.backed_up,
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at?.toISOString() ?? null,
  }));
}
