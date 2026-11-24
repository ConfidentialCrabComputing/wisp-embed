import { randomUUID } from "node:crypto";
import type pg from "pg";
import { createAPIKey } from "./apiKeys.js";
import type { CreatedAPIKey, CredentialKeys } from "./apiKeys.js";
import { insertedRow, inTransaction } from "./database.js";
import { organizationNameData } from "./recordData.js";
import type { Keyring } from "./rootKey.js";
import { openText, sealText } from "./sealedBox.js";
import { organizationBinding } from "./memberTokens.js";

export const organizationBindingPurpose = "wisp-embed/clerk-organization-binding/v1";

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

export interface ClerkLink {
  clerkOrganizationID: string;
  issuer: string;
  bindingKey: Buffer;
}

const clerkOrganizationConstraint = "organizations_clerk_organization_id_key";

function isClerkOrganizationConflict(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "23505" && "constraint" in error && error.constraint === clerkOrganizationConstraint;
}

export async function createOrganization(
  pool: pg.Pool,
  keys: CredentialKeys,
  request: { name: string; monthlyTokenLimit: number },
  clerk: ClerkLink | undefined,
): Promise<{ organization: Organization; bootstrapKey: CreatedAPIKey } | "clerkOrganizationAlreadyLinked"> {
  const organizationID = randomUUID();
  const name = sealText(keys.keyring.organizationKey(organizationID), request.name, organizationNameData(organizationID));
  let clerkOrganizationID: string | null = null;
  let clerkBinding: Buffer | null = null;
  if (clerk) {
    clerkOrganizationID = clerk.clerkOrganizationID;
    clerkBinding = organizationBinding(clerk.bindingKey, clerk.issuer, clerk.clerkOrganizationID, organizationID);
  }
  try {
    return await inTransaction(pool, async (client) => {
      const result = await client.query<OrganizationRow>(
        `INSERT INTO organizations (organization_id, name, monthly_token_limit, clerk_organization_id, clerk_binding) VALUES ($1, $2, $3, $4, $5) RETURNING ${columns}`,
        [organizationID, name, request.monthlyTokenLimit, clerkOrganizationID, clerkBinding],
      );
      const organization = toOrganization(keys.keyring, insertedRow(result));
      const bootstrapKey = await createAPIKey(client, keys, { organizationID, name: "bootstrap", assistantIDs: null });
      return { organization, bootstrapKey };
    });
  } catch (error) {
    if (isClerkOrganizationConflict(error)) {
      return "clerkOrganizationAlreadyLinked";
    }
    throw error;
  }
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

export async function linkClerkOrganization(
  pool: pg.Pool,
  organizationID: string,
  clerk: ClerkLink,
): Promise<"linked" | "organizationNotFound" | "clerkOrganizationAlreadyLinked"> {
  const binding = organizationBinding(clerk.bindingKey, clerk.issuer, clerk.clerkOrganizationID, organizationID);
  try {
    const { rowCount } = await pool.query("UPDATE organizations SET clerk_organization_id = $2, clerk_binding = $3 WHERE organization_id = $1", [
      organizationID,
      clerk.clerkOrganizationID,
      binding,
    ]);
    if (rowCount === 1) {
      return "linked";
    }
    return "organizationNotFound";
  } catch (error) {
    if (isClerkOrganizationConflict(error)) {
      return "clerkOrganizationAlreadyLinked";
    }
    throw error;
  }
}
