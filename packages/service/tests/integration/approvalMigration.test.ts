import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isApprovedMember } from "../../src/approvedMembers.js";
import { migrate } from "../../src/migrate.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";

const migrations = fileURLToPath(new URL("../../migrations", import.meta.url));
const settings = {
  issuer: "https://clerk.example",
  bindingKey: randomBytes(32),
};
let database: pg.Pool;
let databaseURL: string;

function freshDatabase(): void {
  const isolated = isolatedDatabase("wisp_embed_approval_migration");
  beforeAll(async () => {
    await isolated.create();
    databaseURL = isolated.url;
    database = new pg.Pool({ connectionString: isolated.url, max: 1 });
  });
  afterAll(async () => {
    await database.end();
    await isolated.drop();
  });
}

async function migrateBefore(to: string): Promise<void> {
  await database.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
  );
  for (const name of readdirSync(migrations)
    .filter((file) => file.endsWith(".sql") && file < to)
    .sort()) {
    await database.query(readFileSync(`${migrations}/${name}`, "utf8"));
    await database.query("INSERT INTO schema_migrations (name) VALUES ($1)", [
      name,
    ]);
  }
}

async function insertOrganization(
  enrollmentPublicKey: Buffer,
  clerkOrganizationID: string | null,
): Promise<string> {
  const organizationID = randomUUID();
  let clerkBinding: Buffer | null = null;
  if (clerkOrganizationID) {
    clerkBinding = randomBytes(32);
  }
  await database.query(
    "INSERT INTO organizations (organization_id, name, monthly_token_limit, enrollment_public_key, enrollment_binding, clerk_organization_id, clerk_binding, created_at) VALUES ($1, '\\x01', 1000, $2, $3, $4, $5, now() - interval '3 days')",
    [
      organizationID,
      enrollmentPublicKey,
      randomBytes(32),
      clerkOrganizationID,
      clerkBinding,
    ],
  );
  return organizationID;
}

describe("migration 018", () => {
  freshDatabase();

  it("approves existing Organizations at their creation and keeps their Clerk link with no approved Member", async () => {
    await migrateBefore("018");
    const linked = await insertOrganization(randomBytes(32), "org_Existing");
    const plain = await insertOrganization(randomBytes(32), null);
    expect(await migrate(databaseURL)).toEqual([
      "018_organization_requests.sql",
      "019_passkeys.sql",
      "020_documents.sql",
      "021_usage_groups.sql",
      "022_usage_group_limits.sql",
      "023_usage_records_assistant.sql",
      "024_attachment_usage.sql",
      "025_dictation_usage.sql",
      "026_conversation_holders.sql",
      "027_installations.sql",
      "028_back_office_keys.sql",
      "029_self_service.sql",
    ]);
    const { rows } = await database.query<{
      organization_id: string;
      approved: boolean;
      clerk_organization_id: string | null;
    }>(
      "SELECT organization_id, approved_at = created_at AS approved, clerk_organization_id FROM organizations ORDER BY clerk_organization_id NULLS LAST",
    );
    expect(rows).toEqual([
      {
        organization_id: linked,
        approved: true,
        clerk_organization_id: "org_Existing",
      },
      { organization_id: plain, approved: true, clerk_organization_id: null },
    ]);
    expect(
      await isApprovedMember(database, settings, linked, "user_member"),
    ).toBe(false);
    const members = await database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM approved_members",
    );
    expect(members.rows).toEqual([{ count: 0 }]);
  });
});

describe("migration 018 on two Organizations with one enrollment key", () => {
  freshDatabase();

  it("fails and records nothing", async () => {
    await migrateBefore("018");
    const shared = randomBytes(32);
    await insertOrganization(shared, null);
    await insertOrganization(shared, null);
    await expect(migrate(databaseURL)).rejects.toThrow(
      "Migration 018 found one enrollment public key on more than one Organization",
    );
    const { rows } = await database.query(
      "SELECT name FROM schema_migrations WHERE name >= '018'",
    );
    expect(rows).toEqual([]);
  });
});

describe("migration 018 on an Organization linked to Clerk with no enrollment key", () => {
  freshDatabase();

  it("fails and records nothing, since no key could approve its Members afterwards", async () => {
    await migrateBefore("018");
    await database.query(
      "INSERT INTO organizations (organization_id, name, monthly_token_limit, clerk_organization_id, clerk_binding) VALUES ($1, '\\x01', 1000, 'org_Stranded', $2)",
      [randomUUID(), randomBytes(32)],
    );
    await expect(migrate(databaseURL)).rejects.toThrow("Migration 018 found an Organization linked to Clerk with no enrollment key");
    const { rows } = await database.query("SELECT name FROM schema_migrations WHERE name >= '018'");
    expect(rows).toEqual([]);
  });
});
