import { randomUUID } from "node:crypto";
import type pg from "pg";
import { createAPIKey } from "./apiKeys.js";
import type { CreatedAPIKey, CredentialKeys } from "./apiKeys.js";
import { insertedRow, inTransaction } from "./database.js";
import { organizationNameData } from "./recordData.js";
import type { Keyring } from "./rootKey.js";
import { openText, sealText } from "./sealedBox.js";

export interface Organization {
  organizationID: string;
  name: string;
  monthlyTokenLimit: number;
  createdAt: string;
}

interface OrganizationRow {
  organization_id: string;
  name: Buffer;
  monthly_token_limit: string;
  created_at: Date;
}

const columns = "organization_id, name, monthly_token_limit, created_at";

function toOrganization(keyring: Keyring, row: OrganizationRow): Organization {
  const name = openText(keyring.organizationKey(row.organization_id), row.name, organizationNameData(row.organization_id));
  return { organizationID: row.organization_id, name, monthlyTokenLimit: Number(row.monthly_token_limit), createdAt: row.created_at.toISOString() };
}

export async function createOrganization(
  pool: pg.Pool,
  keys: CredentialKeys,
  request: { name: string; monthlyTokenLimit: number },
): Promise<{ organization: Organization; bootstrapKey: CreatedAPIKey }> {
  const organizationID = randomUUID();
  const name = sealText(keys.keyring.organizationKey(organizationID), request.name, organizationNameData(organizationID));
  return inTransaction(pool, async (client) => {
    const result = await client.query<OrganizationRow>(`INSERT INTO organizations (organization_id, name, monthly_token_limit) VALUES ($1, $2, $3) RETURNING ${columns}`, [
      organizationID,
      name,
      request.monthlyTokenLimit,
    ]);
    const organization = toOrganization(keys.keyring, insertedRow(result));
    const bootstrapKey = await createAPIKey(client, keys, { organizationID, name: "bootstrap", assistantIDs: null });
    return { organization, bootstrapKey };
  });
}

export async function setMonthlyTokenLimit(pool: pg.Pool, keyring: Keyring, organizationID: string, monthlyTokenLimit: number): Promise<Organization | undefined> {
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query<OrganizationRow>(`UPDATE organizations SET monthly_token_limit = $2 WHERE organization_id = $1 RETURNING ${columns}`, [
      organizationID,
      monthlyTokenLimit,
    ]);
    return rows.map((row) => toOrganization(keyring, row))[0];
  });
}
