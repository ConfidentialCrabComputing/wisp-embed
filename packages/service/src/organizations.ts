import { createHash, randomUUID } from "node:crypto";
import { fingerprintOf } from "@usewisp/embed-protocol/onboarding";
import type pg from "pg";
import { insertedRow, inTransaction } from "./database.js";
import type { Queryable } from "./database.js";
import { enrollmentBinding } from "./signedRequests.js";
import { organizationNameData } from "./recordData.js";
import type { Keyring } from "./rootKey.js";
import { openText, sealText } from "./sealedBox.js";
import { bindingVerifies } from "./memberTokens.js";
import type { MemberAuthSettings } from "./memberTokens.js";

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

export const clerkOrganizationConstraint = "organizations_clerk_organization_id_key";
export const enrollmentKeyConstraint = "organizations_enrollment_public_key";

export function isUniqueConflict(error: unknown, constraint: string): boolean {
  return error instanceof Error && "code" in error && error.code === "23505" && "constraint" in error && error.constraint === constraint;
}

export async function clerkOrganizationOf(db: Queryable, organizationID: string, memberAuth: Pick<MemberAuthSettings, "issuer" | "bindingKey"> | undefined): Promise<string | undefined> {
  if (!memberAuth) {
    return undefined;
  }
  const { rows } = await db.query<{ clerk_organization_id: string | null; clerk_binding: Buffer | null }>("SELECT clerk_organization_id, clerk_binding FROM organizations WHERE organization_id = $1", [organizationID]);
  const row = rows[0];
  if (!row?.clerk_organization_id || !row.clerk_binding) {
    return undefined;
  }
  if (!bindingVerifies(memberAuth, row.clerk_organization_id, organizationID, row.clerk_binding)) {
    return undefined;
  }
  return row.clerk_organization_id;
}

export interface ListedOrganization extends Organization {
  selfService: boolean;
  limitRequestedAt: string | null;
  clerkOrganizationID: string | null;
  approved: boolean;
  enrollmentFingerprint: string | null;
}

interface ListedRow extends OrganizationRow {
  self_service: boolean;
  limit_requested_at: Date | null;
  clerk_organization_id: string | null;
  clerk_binding: Buffer | null;
  approved: boolean;
  enrollment_public_key: Buffer | null;
}

function fingerprintOfKey(publicKey: Buffer | null): string | null {
  if (!publicKey) {
    return null;
  }
  return fingerprintOf(Uint8Array.from(createHash("sha256").update(publicKey).digest()));
}

export async function listOrganizations(db: Queryable, keyring: Keyring, memberAuth: Pick<MemberAuthSettings, "issuer" | "bindingKey"> | undefined): Promise<ListedOrganization[]> {
  const { rows } = await db.query<ListedRow>(
    `SELECT ${columns}, clerk_organization_id, clerk_binding, approved_at IS NOT NULL AS approved, enrollment_public_key, self_service, limit_requested_at FROM organizations ORDER BY created_at, organization_id`,
  );
  return rows.map((row) => {
    let clerkOrganizationID: string | null = null;
    if (memberAuth && row.clerk_organization_id && row.clerk_binding && bindingVerifies(memberAuth, row.clerk_organization_id, row.organization_id, row.clerk_binding)) {
      clerkOrganizationID = row.clerk_organization_id;
    }
    return { ...toOrganization(keyring, row), clerkOrganizationID, approved: row.approved, enrollmentFingerprint: fingerprintOfKey(row.enrollment_public_key), selfService: row.self_service, limitRequestedAt: row.limit_requested_at?.toISOString() ?? null };
  });
}

export async function createOrganization(
  pool: pg.Pool,
  keys: { keyring: Keyring; enrollmentBindingKey: Buffer },
  request: { name: string; monthlyTokenLimit: number; enrollmentPublicKey: Buffer },
): Promise<Organization | "enrollmentKeyInUse"> {
  const organizationID = randomUUID();
  const name = sealText(keys.keyring.organizationKey(organizationID), request.name, organizationNameData(organizationID));
  const binding = enrollmentBinding(keys.enrollmentBindingKey, organizationID, request.enrollmentPublicKey);
  try {
    const result = await pool.query<OrganizationRow>(
      `INSERT INTO organizations (organization_id, name, monthly_token_limit, enrollment_public_key, enrollment_binding, approved_at)
       VALUES ($1, $2, $3, $4, $5, now()) RETURNING ${columns}`,
      [organizationID, name, request.monthlyTokenLimit, request.enrollmentPublicKey, binding],
    );
    return toOrganization(keys.keyring, insertedRow(result));
  } catch (error) {
    if (isUniqueConflict(error, enrollmentKeyConstraint)) {
      return "enrollmentKeyInUse";
    }
    throw error;
  }
}

export async function setMonthlyTokenLimit(pool: pg.Pool, keyring: Keyring, organizationID: string, monthlyTokenLimit: number): Promise<Organization | undefined> {
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query<OrganizationRow>(`UPDATE organizations SET monthly_token_limit = $2, self_service = false, limit_requested_at = NULL WHERE organization_id = $1 RETURNING ${columns}`, [
      organizationID,
      monthlyTokenLimit,
    ]);
    return rows.map((row) => toOrganization(keyring, row))[0];
  });
}

async function missingOrApproved(db: Queryable, organizationID: string): Promise<"organizationNotFound" | "organizationAlreadyApproved"> {
  const { rows } = await db.query("SELECT 1 FROM organizations WHERE organization_id = $1", [organizationID]);
  if (rows.length === 0) {
    return "organizationNotFound";
  }
  return "organizationAlreadyApproved";
}

export async function approveOrganization(
  pool: pg.Pool,
  keyring: Keyring,
  organizationID: string,
  monthlyTokenLimit: number,
): Promise<Organization | "organizationNotFound" | "organizationAlreadyApproved"> {
  const { rows } = await pool.query<OrganizationRow>(
    `UPDATE organizations SET approved_at = now(), monthly_token_limit = $2 WHERE organization_id = $1 AND approved_at IS NULL RETURNING ${columns}`,
    [organizationID, monthlyTokenLimit],
  );
  const [row] = rows;
  if (!row) {
    return missingOrApproved(pool, organizationID);
  }
  return toOrganization(keyring, row);
}

export async function deleteOrganizationRequest(pool: pg.Pool, organizationID: string): Promise<"deleted" | "organizationNotFound" | "organizationAlreadyApproved"> {
  const { rowCount } = await pool.query("DELETE FROM organizations WHERE organization_id = $1 AND approved_at IS NULL", [organizationID]);
  if (rowCount === 1) {
    return "deleted";
  }
  return missingOrApproved(pool, organizationID);
}

export async function readOrganization(db: Queryable, keyring: Keyring, organizationID: string, passkeysEnabled: boolean): Promise<Pick<Organization, "organizationID" | "name" | "monthlyTokenLimit"> & { hasRecoveryKey: boolean; hasPasskeys: boolean; selfService: boolean; passkeyOwned: boolean; limitRequestedAt: string | null }> {
  const row = insertedRow(
    await db.query<OrganizationRow & { has_recovery_key: boolean; has_passkeys: boolean; self_service: boolean; passkey_owned: boolean; limit_requested_at: Date | null }>(
      `SELECT ${columns}, self_service, passkey_owned, limit_requested_at, recovery_public_key IS NOT NULL AS has_recovery_key,
              EXISTS (SELECT 1 FROM organization_passkeys WHERE organization_id = $1) AS has_passkeys
         FROM organizations WHERE organization_id = $1`,
      [organizationID],
    ),
  );
  const { name, monthlyTokenLimit } = toOrganization(keyring, row);
  return {
    organizationID,
    name,
    monthlyTokenLimit,
    hasRecoveryKey: row.has_recovery_key && !row.passkey_owned,
    hasPasskeys: passkeysEnabled && row.has_passkeys,
    selfService: row.self_service,
    passkeyOwned: row.passkey_owned,
    limitRequestedAt: row.limit_requested_at?.toISOString() ?? null,
  };
}
