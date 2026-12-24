import { randomInt, randomUUID } from "node:crypto";
import type { Installation } from "@usewisp/embed-protocol/installation";
import { isLocalPanelBase, localInstallationID, localPanelPorts, panelOriginOf } from "@usewisp/embed-protocol/panelOrigin";
import type { Scope } from "./assistants.js";
import { insertedRow } from "./database.js";
import type { Queryable } from "./database.js";
import { installationData } from "./recordData.js";
import type { Keyring } from "./rootKey.js";
import { openText, sealText } from "./sealedBox.js";

interface InstallationRow {
  installation_id: string;
  organization_id: string;
  assistant_id: string;
  panel_origin: string;
  active: boolean;
  site_origin: Buffer;
  created_at: Date;
  updated_at: Date;
}

export interface OwnedInstallation extends Installation {
  organizationID: string;
}

const columns = "installation_id, organization_id, assistant_id, panel_origin, active, site_origin, created_at, updated_at";
const inScope = "organization_id = $1 AND ($2::uuid[] IS NULL OR assistant_id = ANY($2::uuid[]))";
const localAttempts = 200;

function toInstallation(keyring: Keyring, row: InstallationRow): Installation {
  return {
    installationID: row.installation_id,
    assistantID: row.assistant_id,
    panelOrigin: row.panel_origin,
    active: row.active,
    siteOrigin: openText(keyring.organizationKey(row.organization_id), row.site_origin, installationData(row.organization_id, row.assistant_id, row.installation_id)),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function newInstallationID(panelBase: string): string {
  if (!isLocalPanelBase(panelBase)) {
    return randomUUID();
  }
  return localInstallationID(randomUUID(), randomInt(localPanelPorts.first, localPanelPorts.last + 1));
}

export async function createInstallation(db: Queryable, keyring: Keyring, panelBase: string, organizationID: string, input: { assistantID: string; siteOrigin: string }): Promise<Installation | "panelOriginsUsedUp"> {
  for (let attempt = 0; attempt < localAttempts; attempt += 1) {
    const installationID = newInstallationID(panelBase);
    const siteOrigin = sealText(keyring.organizationKey(organizationID), input.siteOrigin, installationData(organizationID, input.assistantID, installationID));
    const result = await db.query<InstallationRow>(
      `INSERT INTO installations (installation_id, organization_id, assistant_id, panel_origin, site_origin) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (panel_origin) DO NOTHING RETURNING ${columns}`,
      [installationID, organizationID, input.assistantID, panelOriginOf(panelBase, installationID), siteOrigin],
    );
    if (result.rows.length > 0) {
      return toInstallation(keyring, insertedRow(result));
    }
  }
  return "panelOriginsUsedUp";
}

export async function listInstallations(db: Queryable, keyring: Keyring, scope: Scope): Promise<Installation[]> {
  const { rows } = await db.query<InstallationRow>(`SELECT ${columns} FROM installations WHERE ${inScope} ORDER BY created_at, installation_id`, [scope.organizationID, scope.assistantIDs]);
  return rows.map((row) => toInstallation(keyring, row));
}

export async function readPanelInstallation(db: Queryable, keyring: Keyring, key: { installationID: string } | { panelOrigin: string }): Promise<OwnedInstallation | undefined> {
  let column = "panel_origin";
  if ("installationID" in key) {
    column = "installation_id";
  }
  const { rows } = await db.query<InstallationRow>(`SELECT ${columns} FROM installations WHERE ${column} = $1`, Object.values(key));
  return rows.map((row) => ({ organizationID: row.organization_id, ...toInstallation(keyring, row) }))[0];
}

export async function setInstallationActive(db: Queryable, keyring: Keyring, scope: Scope, installationID: string, active: boolean): Promise<Installation | undefined> {
  const { rows } = await db.query<InstallationRow>(`UPDATE installations SET active = $4, updated_at = now() WHERE ${inScope} AND installation_id = $3 RETURNING ${columns}`, [scope.organizationID, scope.assistantIDs, installationID, active]);
  return rows.map((row) => toInstallation(keyring, row))[0];
}

export async function deleteInstallation(db: Queryable, scope: Scope, installationID: string): Promise<boolean> {
  const { rowCount } = await db.query(`DELETE FROM installations WHERE ${inScope} AND installation_id = $3`, [scope.organizationID, scope.assistantIDs, installationID]);
  return rowCount === 1;
}
