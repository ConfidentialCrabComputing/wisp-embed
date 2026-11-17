import { randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate, migrationLockID } from "../../src/migrate.js";
import { databaseURL } from "../helpers/stack.js";

const admin = new pg.Pool({ connectionString: databaseURL, max: 1 });
const databaseName = `wisp_embed_schema_${randomBytes(6).toString("hex")}`;
const freshURL = new URL(databaseURL);
freshURL.pathname = `/${databaseName}`;
let database: pg.Pool;

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${databaseName}`);
  database = new pg.Pool({ connectionString: freshURL.toString(), max: 4 });
});

afterAll(async () => {
  await database.end();
  await admin.query(`DROP DATABASE ${databaseName}`);
  await admin.end();
});

describe("the database schema", () => {
  it("applies each migration exactly once when instances migrate concurrently", async () => {
    const freshDatabase = freshURL.toString();
    const applied = await Promise.all([migrate(freshDatabase), migrate(freshDatabase), migrate(freshDatabase)]);
    const migrations = readdirSync(new URL("../../migrations", import.meta.url)).sort();
    expect(applied.flat().sort()).toEqual(migrations);
    expect(await migrate(freshDatabase)).toEqual([]);
  });

  it("waits for another instance's migration lock longer than the pool's query timeout", async () => {
    const holder = await database.connect();
    await holder.query("SELECT pg_advisory_lock($1)", [migrationLockID]);
    let settled = false;
    const waiting = migrate(freshURL.toString()).finally(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 5_500));
    expect(settled).toBe(false);
    await holder.query("SELECT pg_advisory_unlock($1)", [migrationLockID]);
    holder.release();
    await expect(waiting).resolves.toEqual([]);
  });

  it("puts a non-null Organization id on every domain table", async () => {
    await migrate(freshURL.toString());
    const { rows } = await database.query<{ table_name: string; is_nullable: string | null; data_type: string | null }>(
      `SELECT t.table_name, c.is_nullable, c.data_type
         FROM information_schema.tables t
         LEFT JOIN information_schema.columns c
           ON c.table_schema = t.table_schema AND c.table_name = t.table_name AND c.column_name = 'organization_id'
        WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND t.table_name <> 'schema_migrations'
        ORDER BY t.table_name`,
    );
    expect(rows.map((row) => row.table_name)).toEqual(["api_keys", "assistants", "organizations"]);
    expect(rows.filter((row) => row.is_nullable !== "NO" || row.data_type !== "uuid")).toEqual([]);
  });
});
