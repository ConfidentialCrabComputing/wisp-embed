import pg from "pg";

export function createPool(databaseURL: string): pg.Pool {
  const pool = new pg.Pool({ connectionString: databaseURL, max: 5, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 10_000, query_timeout: 5_000 });
  pool.on("error", () => undefined);
  return pool;
}
