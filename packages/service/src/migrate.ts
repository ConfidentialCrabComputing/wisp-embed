import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";

const migrationsDirectory = fileURLToPath(new URL("../migrations", import.meta.url));

export const migrationLockID = 4711_2027;

/*
 * Applies every .sql file of migrations/ not yet recorded in
 * schema_migrations, in filename order, one transaction per file, under an
 * advisory lock so concurrent instances wait for each other instead of racing.
 * It uses its own connection, without the pool's query timeout, so an
 * instance waits for the lock as long as another one takes to migrate.
 */
export async function migrate(databaseURL: string): Promise<string[]> {
  const client = new pg.Client({ connectionString: databaseURL, connectionTimeoutMillis: 5_000 });
  client.on("error", () => undefined);
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [migrationLockID]);
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const applied = new Set((await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((row) => row.name));
    const pending = readdirSync(migrationsDirectory)
      .filter((name) => name.endsWith(".sql") && !applied.has(name))
      .sort();
    for (const name of pending) {
      await client.query("BEGIN");
      try {
        await client.query(readFileSync(`${migrationsDirectory}/${name}`, "utf8"));
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    return pending;
  } finally {
    await client.end();
  }
}
