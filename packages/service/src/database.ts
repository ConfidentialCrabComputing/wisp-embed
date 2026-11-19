import pg from "pg";

export type Queryable = Pick<pg.PoolClient, "query">;

export function createPool(databaseURL: string): pg.Pool {
  const pool = new pg.Pool({ connectionString: databaseURL, max: 5, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 10_000, query_timeout: 5_000 });
  pool.on("error", () => undefined);
  return pool;
}

export async function inTransaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch((rollbackError: Error) => {
      broken = rollbackError;
    });
    throw error;
  } finally {
    client.release(broken);
  }
}

export function insertedRow<T extends pg.QueryResultRow>(result: pg.QueryResult<T>): T {
  const [row] = result.rows;
  if (!row) {
    throw new Error("The statement returned no row");
  }
  return row;
}

export async function withRetries<T>(work: () => Promise<T>, attempts: number, pauseMs: number): Promise<T | undefined> {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (attempt > 1) {
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
    try {
      return await work();
    } catch {
      continue;
    }
  }
  return undefined;
}
