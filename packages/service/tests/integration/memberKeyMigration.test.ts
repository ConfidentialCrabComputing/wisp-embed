import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authenticate,
  parseKey,
  verifierOf,
  verifierPurpose,
} from "../../src/apiKeys.js";
import { migrate } from "../../src/migrate.js";
import { deriveKey } from "../../src/rootKey.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";

const migrations = fileURLToPath(new URL("../../migrations", import.meta.url));
let database: pg.Pool;
let databaseURL: string;

function freshDatabase(): void {
  const isolated = isolatedDatabase("wisp_embed_member_key_migration");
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

async function migrateBetween(from: string, to: string): Promise<void> {
  for (const name of readdirSync(migrations)
    .filter((file) => file.endsWith(".sql") && file >= from && file < to)
    .sort()) {
    await database.query(readFileSync(`${migrations}/${name}`, "utf8"));
    await database.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    await database.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
  }
}

async function keyCount(organizationID: string): Promise<number> {
  const { rows } = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM api_keys WHERE organization_id = $1", [organizationID]);
  return rows[0]?.count ?? 0;
}

async function insertOrganization(): Promise<string> {
  const organizationID = randomUUID();
  await database.query(
    "INSERT INTO organizations (organization_id, name, monthly_token_limit) VALUES ($1, '\\x01', 1000)",
    [organizationID],
  );
  return organizationID;
}

async function memberKeyCreation(
  organizationID: string,
): Promise<boolean | undefined> {
  const { rows } = await database.query<{ member_key_creation: boolean }>(
    "SELECT member_key_creation FROM organizations WHERE organization_id = $1",
    [organizationID],
  );
  return rows[0]?.member_key_creation;
}

async function insertKey(
  verifierKey: Buffer,
  organizationID: string,
  createdByMember: Buffer | null,
): Promise<string> {
  const keyID = randomBytes(16).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  const verifier = verifierOf(
    verifierKey,
    { keyID, organizationID, assistantIDs: null },
    secret,
  );
  await database.query(
    "INSERT INTO api_keys (key_id, organization_id, name, verifier, created_by_member) VALUES ($1, $2, '\\x01', $3, $4)",
    [keyID, organizationID, verifier, createdByMember],
  );
  return `wek_${keyID}_${secret}`;
}

describe("migration 016", () => {
  freshDatabase();

  it("keeps Member key creation closed for an existing Organization and opens it for a new one", async () => {
    await migrateBetween("0", "016");
    const existing = await insertOrganization();
    await migrateBetween("016", "017");
    const created = await insertOrganization();
    expect(await memberKeyCreation(existing)).toBe(false);
    expect(await memberKeyCreation(created)).toBe(true);
  });
});

describe("migration 017 on an Organization whose only full-access keys Members created", () => {
  freshDatabase();

  it("fails and leaves every key, column and recorded migration as it was", async () => {
    await migrateBetween("0", "017");
    const verifierKey = deriveKey(randomBytes(32), verifierPurpose);
    const organizationID = await insertOrganization();
    const memberKey = await insertKey(verifierKey, organizationID, Buffer.from("sealed-creator"));
    await expect(migrate(databaseURL)).rejects.toThrow("Migration 017 would leave an Organization with no full-access key from its backend");
    expect(await keyCount(organizationID)).toBe(1);
    expect(await database.query("SELECT 1 FROM api_keys WHERE key_id = $1", [parseKey(memberKey)?.keyID])).toMatchObject({ rowCount: 1 });
    expect(await memberKeyCreation(organizationID)).toBe(true);
    const { rows } = await database.query<{ name: string }>("SELECT name FROM schema_migrations WHERE name >= '017'");
    expect(rows).toEqual([]);
  });
});

describe("migration 017 on an Organization with a full-access key from its backend", () => {
  freshDatabase();

  it("deletes the keys Members created, drops Member key creation, and keeps the backend key working", async () => {
    await migrateBetween("0", "017");
    const verifierKey = deriveKey(randomBytes(32), verifierPurpose);
    const organizationID = await insertOrganization();
    const backendKey = await insertKey(verifierKey, organizationID, null);
    const memberKey = await insertKey(verifierKey, organizationID, Buffer.from("sealed-creator"));
    expect(await keyCount(organizationID)).toBe(2);
    expect(await migrate(databaseURL)).toEqual(["017_key_approval.sql", "018_organization_requests.sql", "019_passkeys.sql", "020_documents.sql", "021_usage_groups.sql", "022_usage_group_limits.sql", "023_usage_records_assistant.sql", "024_attachment_usage.sql", "025_dictation_usage.sql", "026_conversation_holders.sql", "027_installations.sql", "028_back_office_keys.sql", "029_self_service.sql"]);
    expect(await authenticate(database, verifierKey, memberKey)).toBeUndefined();
    expect(await authenticate(database, verifierKey, backendKey)).toMatchObject({ credential: "apiKey", organizationID, assistantIDs: null });
    expect(await keyCount(organizationID)).toBe(1);
    const columns = await database.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_name = 'organizations' AND column_name IN ('member_key_creation', 'recovery_public_key', 'recovery_binding') ORDER BY column_name");
    expect(columns.rows.map((row) => row.column_name)).toEqual(["recovery_binding", "recovery_public_key"]);
  });
});
