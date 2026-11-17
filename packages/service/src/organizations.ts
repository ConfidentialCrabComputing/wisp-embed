import { randomUUID } from "node:crypto";
import type pg from "pg";
import { createAPIKey } from "./apiKeys.js";
import type { CreatedAPIKey } from "./apiKeys.js";
import { insertedRow, inTransaction } from "./database.js";
import type { Queryable } from "./database.js";

export interface Organization {
  organizationID: string;
  name: string;
  monthlyTokenLimit: number;
  createdAt: string;
}

interface OrganizationRow {
  organization_id: string;
  name: string;
  monthly_token_limit: string;
  created_at: Date;
}

const columns = "organization_id, name, monthly_token_limit, created_at";

function toOrganization(row: OrganizationRow): Organization {
  return { organizationID: row.organization_id, name: row.name, monthlyTokenLimit: Number(row.monthly_token_limit), createdAt: row.created_at.toISOString() };
}

export async function createOrganization(
  pool: pg.Pool,
  verifierKey: Buffer,
  request: { name: string; monthlyTokenLimit: number },
): Promise<{ organization: Organization; bootstrapKey: CreatedAPIKey }> {
  return inTransaction(pool, async (client) => {
    const result = await client.query<OrganizationRow>(`INSERT INTO organizations (organization_id, name, monthly_token_limit) VALUES ($1, $2, $3) RETURNING ${columns}`, [
      randomUUID(),
      request.name,
      request.monthlyTokenLimit,
    ]);
    const organization = toOrganization(insertedRow(result));
    const bootstrapKey = await createAPIKey(client, verifierKey, { organizationID: organization.organizationID, name: "bootstrap", assistantIDs: null });
    return { organization, bootstrapKey };
  });
}

export async function setMonthlyTokenLimit(db: Queryable, organizationID: string, monthlyTokenLimit: number): Promise<Organization | undefined> {
  const { rows } = await db.query<OrganizationRow>(`UPDATE organizations SET monthly_token_limit = $2 WHERE organization_id = $1 RETURNING ${columns}`, [
    organizationID,
    monthlyTokenLimit,
  ]);
  return rows.map(toOrganization)[0];
}
