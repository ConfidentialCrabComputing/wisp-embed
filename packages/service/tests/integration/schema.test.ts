import { readdirSync, readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate, migrationLockID } from "../../src/migrate.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";

const fresh = isolatedDatabase("wisp_embed_schema");
let database: pg.Pool;

beforeAll(async () => {
  await fresh.create();
  database = new pg.Pool({ connectionString: fresh.url, max: 4 });
});

afterAll(async () => {
  await database.end();
  await fresh.drop();
});

describe("the database schema", () => {
  it("applies each migration exactly once when instances migrate concurrently", async () => {
    const freshDatabase = fresh.url;
    const applied = await Promise.all([migrate(freshDatabase), migrate(freshDatabase), migrate(freshDatabase)]);
    const migrations = readdirSync(new URL("../../migrations", import.meta.url)).sort();
    expect(applied.flat().sort()).toEqual(migrations);
    expect(await migrate(freshDatabase)).toEqual([]);
  });

  it("waits for another instance's migration lock longer than the pool's query timeout", async () => {
    const holder = await database.connect();
    await holder.query("SELECT pg_advisory_lock($1)", [migrationLockID]);
    let settled = false;
    const waiting = migrate(fresh.url).finally(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 5_500));
    expect(settled).toBe(false);
    await holder.query("SELECT pg_advisory_unlock($1)", [migrationLockID]);
    holder.release();
    await expect(waiting).resolves.toEqual([]);
  });

  it("puts a non-null Organization id on every domain table", async () => {
    await migrate(fresh.url);
    const { rows } = await database.query<{ table_name: string; is_nullable: string | null; data_type: string | null }>(
      `SELECT t.table_name, c.is_nullable, c.data_type
         FROM information_schema.tables t
         LEFT JOIN information_schema.columns c
           ON c.table_schema = t.table_schema AND c.table_name = t.table_name AND c.column_name = 'organization_id'
        WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND t.table_name <> 'schema_migrations'
        ORDER BY t.table_name`,
    );
    expect(rows.map((row) => row.table_name)).toEqual(["api_keys", "assistants", "contextual_updates", "conversation_entries", "conversation_images", "conversations", "knowledge_files", "organizations", "usage_holds", "usage_records"]);
    expect(rows.filter((row) => row.is_nullable !== "NO" || row.data_type !== "uuid")).toEqual([]);
  });

  it("refuses to seal a database that already holds plaintext, and leaves it as it was", async () => {
    const plaintext = isolatedDatabase("wisp_embed_plaintext");
    await plaintext.create();
    const direct = new pg.Pool({ connectionString: plaintext.url, max: 1 });
    try {
      const directory = new URL("../../migrations/", import.meta.url);
      const before = readdirSync(directory)
        .filter((name) => name < "004")
        .sort();
      await direct.query("CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
      for (const name of before) {
        await direct.query(readFileSync(new URL(name, directory), "utf8"));
        await direct.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
      }
      await direct.query("INSERT INTO organizations (organization_id, name, monthly_token_limit) VALUES (gen_random_uuid(), 'Plaintext', 1)");
      await expect(migrate(plaintext.url)).rejects.toThrow("Encryption at rest cannot convert stored plaintext: recreate this database before migrating");
      expect((await direct.query("SELECT name FROM organizations")).rows).toEqual([{ name: "Plaintext" }]);
      expect((await direct.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name")).rows.map((row) => row.name)).toEqual(before);
    } finally {
      await direct.end();
      await plaintext.drop();
    }
  });
});
