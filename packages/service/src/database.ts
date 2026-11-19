import pg from "pg";

export type Queryable = Pick<pg.PoolClient, "query">;

export interface PoolOptions {
  max: number;
  queryTimeoutMs?: number;
  statementTimeoutMs?: number;
}

export const requestPoolOptions: PoolOptions = { max: 5, queryTimeoutMs: 5_000 };

export function createPool(databaseURL: string, options: PoolOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString: databaseURL,
    max: options.max,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 10_000,
    query_timeout: options.queryTimeoutMs,
    statement_timeout: options.statementTimeoutMs,
  });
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
