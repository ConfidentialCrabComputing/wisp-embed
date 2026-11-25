import pg from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { createPool, inTransaction, requestPoolOptions } from "../../src/database.js";
import { databaseURL } from "../helpers/stack.js";

let pool: pg.Pool | undefined;

afterEach(async () => {
  await pool?.end();
  pool = undefined;
});

describe("a transaction", () => {
  it("keeps a connection whose rollback went through", async () => {
    pool = new pg.Pool({ connectionString: databaseURL, max: 1 });
    const firstPID = (await pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid;
    await expect(inTransaction(pool, () => Promise.reject(new Error("refused")))).rejects.toThrow("refused");
    const { rows } = await pool.query<{ pid: number; inTransaction: boolean }>(`SELECT pg_backend_pid() AS pid, now() <> statement_timestamp() AS "inTransaction"`);
    expect(rows).toEqual([{ pid: firstPID, inTransaction: false }]);
  });

  it("discards a connection whose rollback timed out instead of returning it inside its transaction", async () => {
    pool = new pg.Pool({ connectionString: databaseURL, max: 1, query_timeout: 200 });
    const firstPID = (await pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid;
    await expect(inTransaction(pool, (client) => client.query("SELECT pg_sleep(0.6)"))).rejects.toThrow("Query read timeout");
    await new Promise((resolve) => setTimeout(resolve, 600));
    const { rows } = await pool.query<{ pid: number; inTransaction: boolean }>(`SELECT pg_backend_pid() AS pid, now() <> statement_timestamp() AS "inTransaction"`);
    expect(rows[0]?.pid).not.toBe(firstPID);
    expect(rows[0]?.inTransaction).toBe(false);
  });

  it("discards a connection whose statement the client stopped waiting for, even when a rollback would have gone through", async () => {
    pool = new pg.Pool({ connectionString: databaseURL, max: 1, query_timeout: 200 });
    const firstPID = (await pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid;
    await expect(inTransaction(pool, (client) => client.query("SELECT pg_sleep(0.25)"))).rejects.toThrow("Query read timeout");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid).not.toBe(firstPID);
  });

  it("bounds a request's statements and lock waits on the server, below the client's own wait", async () => {
    const requests = createPool(databaseURL, requestPoolOptions);
    try {
      const { rows } = await requests.query<{ statement: string; lock: string }>("SELECT current_setting('statement_timeout') AS statement, current_setting('lock_timeout') AS lock");
      expect(rows).toEqual([{ statement: "4s", lock: "3s" }]);
      expect([requestPoolOptions.lockTimeoutMs, requestPoolOptions.statementTimeoutMs, requestPoolOptions.queryTimeoutMs]).toEqual([3_000, 4_000, 5_000]);
    } finally {
      await requests.end();
    }
  });
});
