import pg from "pg";

export type Queryable = Pick<pg.PoolClient, "query">;

export interface PoolOptions {
  max: number;
  queryTimeoutMs?: number;
  statementTimeoutMs?: number;
  lockTimeoutMs?: number;
}

export const requestPoolOptions: PoolOptions = { max: 5, queryTimeoutMs: 5_000, statementTimeoutMs: 4_000, lockTimeoutMs: 3_000 };

const clientTimeout = "Query read timeout";

export function createPool(databaseURL: string, options: PoolOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString: databaseURL,
    max: options.max,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 10_000,
    query_timeout: options.queryTimeoutMs,
    statement_timeout: options.statementTimeoutMs,
    lock_timeout: options.lockTimeoutMs,
  });
  pool.on("error", () => undefined);
  return pool;
}

/*
 * Runs work in one transaction on one pooled connection. A statement the
 * client gave up waiting for leaves the connection's state unknown, so that
 * connection is destroyed instead of rolled back, and so is one whose
 * rollback failed; after any other failure the rollback returns it clean.
 */
export async function inTransaction<T>(pool: Pick<pg.Pool, "connect">, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    if (error instanceof Error && error.message === clientTimeout) {
      broken = error;
      throw error;
    }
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
