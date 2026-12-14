import { createHmac } from "node:crypto";
import type { Queryable } from "./database.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import { approvedMemberData } from "./recordData.js";
import { lengthPrefixed } from "./rootKey.js";
import type { Keyring } from "./rootKey.js";
import { openText, sealText } from "./sealedBox.js";

type MemberHashSettings = Pick<MemberAuthSettings, "issuer" | "bindingKey">;

export function memberHash(
  settings: MemberHashSettings,
  organizationID: string,
  userID: string,
): Buffer {
  return createHmac("sha256", settings.bindingKey)
    .update(
      lengthPrefixed([
        "approved-member",
        "v1",
        settings.issuer,
        organizationID,
        userID,
      ]),
    )
    .digest();
}

export async function approveMember(
  db: Queryable,
  keyring: Keyring,
  settings: MemberHashSettings,
  organizationID: string,
  userID: string,
): Promise<void> {
  const hash = memberHash(settings, organizationID, userID);
  const member = sealText(
    keyring.organizationKey(organizationID),
    userID,
    approvedMemberData(organizationID, hash),
  );
  await db.query(
    "INSERT INTO approved_members (organization_id, member_hash, member) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
    [organizationID, hash, member],
  );
}

export async function removeMember(
  db: Queryable,
  settings: MemberHashSettings,
  organizationID: string,
  userID: string,
): Promise<boolean> {
  const { rowCount } = await db.query(
    "DELETE FROM approved_members WHERE organization_id = $1 AND member_hash = $2",
    [organizationID, memberHash(settings, organizationID, userID)],
  );
  return rowCount === 1;
}

export async function isApprovedMember(
  db: Queryable,
  settings: MemberHashSettings,
  organizationID: string,
  userID: string,
): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT 1 FROM approved_members WHERE organization_id = $1 AND member_hash = $2",
    [organizationID, memberHash(settings, organizationID, userID)],
  );
  return rows.length > 0;
}

export async function listApprovedMembers(
  db: Queryable,
  keyring: Keyring,
  organizationID: string,
): Promise<string[]> {
  const { rows } = await db.query<{ member_hash: Buffer; member: Buffer }>(
    "SELECT member_hash, member FROM approved_members WHERE organization_id = $1 ORDER BY created_at",
    [organizationID],
  );
  return rows.map((row) =>
    openText(
      keyring.organizationKey(organizationID),
      row.member,
      approvedMemberData(organizationID, row.member_hash),
    ),
  );
}
