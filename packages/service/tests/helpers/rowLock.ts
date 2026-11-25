import type pg from "pg";

export interface HeldRowLock {
  blocked: () => Promise<number>;
  run: (statement: string, values: unknown[]) => Promise<void>;
  commit: () => Promise<void>;
  release: () => Promise<void>;
}

/*
 * Holds the Organization row FOR UPDATE on a connection of its own, as a
 * concurrent rotation would. blocked counts the backends waiting on it,
 * directly or behind another waiter, so a test can see a request queue up
 * before it changes rows and commits.
 */
export async function holdOrganizationRow(database: pg.Pool, organizationID: string): Promise<HeldRowLock> {
  const holder = await database.connect();
  await holder.query("BEGIN");
  await holder.query("SELECT 1 FROM organizations WHERE organization_id = $1 FOR UPDATE", [organizationID]);
  const { rows } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
  const pid = rows[0]?.pid;
  return {
    blocked: async () =>
      (
        await database.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM pg_stat_activity waiting
              WHERE $1 = ANY(pg_blocking_pids(waiting.pid))
                 OR EXISTS (SELECT 1 FROM pg_stat_activity first WHERE $1 = ANY(pg_blocking_pids(first.pid)) AND first.pid = ANY(pg_blocking_pids(waiting.pid)))`,
          [pid],
        )
      ).rows[0]?.count ?? 0,
    run: async (statement, values) => {
      await holder.query(statement, values);
    },
    commit: async () => {
      await holder.query("COMMIT");
    },
    release: async () => {
      await holder.query("ROLLBACK");
      holder.release();
    },
  };
}
