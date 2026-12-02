import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";

const isolated = isolatedDatabase("wisp_embed_member_key_migration");
const migrations = fileURLToPath(new URL("../../migrations", import.meta.url));
let database: pg.Pool;

beforeAll(async () => {
  await isolated.create();
  database = new pg.Pool({ connectionString: isolated.url, max: 1 });
});

afterAll(async () => {
  await database.end();
  await isolated.drop();
});

async function migrateBetween(from: string, to: string): Promise<void> {
  for (const name of readdirSync(migrations).filter((file) => file.endsWith(".sql") && file >= from && file < to).sort()) {
    await database.query(readFileSync(`${migrations}/${name}`, "utf8"));
  }
}

async function insertOrganization(): Promise<string> {
  const organizationID = randomUUID();
  await database.query("INSERT INTO organizations (organization_id, name, monthly_token_limit) VALUES ($1, '\\x01', 1000)", [organizationID]);
  return organizationID;
}

async function memberKeyCreation(organizationID: string): Promise<boolean | undefined> {
  const { rows } = await database.query<{ member_key_creation: boolean }>("SELECT member_key_creation FROM organizations WHERE organization_id = $1", [organizationID]);
  return rows[0]?.member_key_creation;
}

describe("migration 016", () => {
  it("keeps Member key creation closed for an existing Organization and opens it for a new one", async () => {
    await migrateBetween("0", "016");
    const existing = await insertOrganization();
    await migrateBetween("016", "017");
    const created = await insertOrganization();
    expect(await memberKeyCreation(existing)).toBe(false);
    expect(await memberKeyCreation(created)).toBe(true);
  });
});
