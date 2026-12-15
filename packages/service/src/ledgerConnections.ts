import pg from "pg";
import { createPool } from "./database.js";

export interface LedgerConnections {
  run: <T>(work: (client: pg.PoolClient) => Promise<T>, timeoutMs: number, onGivenUp: (backendEnded: Promise<void>) => void) => Promise<T>;
  close: () => Promise<void>;
}

interface Backend {
  pid: number;
  started: string;
}

export const ledgerStatementMs = 2_000;
const endPollMs = 100;
const maxEndWaitMs = 30_000;

class GivenUp extends Error {}

export class LedgerClosed extends Error {}

function within<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new GivenUp("The ledger write took too long"));
    if (signal.aborted) {
      return onAbort();
    }
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

async function endBackend(databaseURL: string, backend: Backend): Promise<void> {
  const client = new pg.Client({ connectionString: databaseURL, connectionTimeoutMillis: 5_000, query_timeout: 5_000 });
  client.on("error", () => undefined);
  try {
    await client.connect();
    const match = "pid = $1 AND backend_start::text = $2";
    await client.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE ${match}`, [backend.pid, backend.started]);
    const until = Date.now() + maxEndWaitMs;
    while (Date.now() < until && (await client.query(`SELECT 1 FROM pg_stat_activity WHERE ${match}`, [backend.pid, backend.started])).rowCount) {
      await new Promise((resolve) => setTimeout(resolve, endPollMs));
    }
  } catch {
    await new Promise((resolve) => setTimeout(resolve, maxEndWaitMs));
  } finally {
    await client.end().catch(() => undefined);
  }
}

/*
 * The ledger's own pool, with the service's own queue in front of it: a
 * write takes a connection only for its statement, a write given up while it
 * waits leaves the queue and never gets one, and a write given up or whose
 * connection failed after its statement went out has its backend ended on
 * the server, matched by process ID and start time together, since
 * PostgreSQL goes on with a statement it has received even after the
 * connection closes; only an error answered by the server leaves the outcome
 * known. Each connection keeps an error listener for its whole life, since
 * the pool takes its own off a connection it hands out. Backends end one at a
 * time, so at most one connection outside the pool exists for that. onGivenUp
 * gets the promise that settles once that backend is gone from
 * pg_stat_activity.
 */
export function createLedgerConnections(databaseURL: string, size: number): LedgerConnections {
  const pool = createPool(databaseURL, { max: size, statementTimeoutMs: ledgerStatementMs });
  pool.on("connect", (client) => client.on("error", () => undefined));
  const backends = new WeakMap<pg.PoolClient, Backend>();
  const waiters: (() => void)[] = [];
  let taken = 0;
  let closed = false;
  let ending: Promise<void> = Promise.resolve();

  const free = () => {
    taken -= 1;
    const next = waiters.shift();
    if (next) {
      taken += 1;
      next();
    }
  };

  const slot = (signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (taken < size) {
        taken += 1;
        return resolve();
      }
      waiters.push(resolve);
      signal.addEventListener("abort", () => {
        const index = waiters.indexOf(resolve);
        if (index >= 0) {
          waiters.splice(index, 1);
          reject(new GivenUp("The ledger write waited too long"));
        }
      });
    });

  const backendOf = async (client: pg.PoolClient): Promise<Backend> => {
    const known = backends.get(client);
    if (known) {
      return known;
    }
    const { rows } = await client.query<Backend>("SELECT pid, backend_start::text AS started FROM pg_stat_activity WHERE pid = pg_backend_pid()");
    const [backend] = rows;
    if (!backend) {
      throw new Error("The ledger connection has no backend");
    }
    backends.set(client, backend);
    return backend;
  };

  const run: LedgerConnections["run"] = async (work, timeoutMs, onGivenUp) => {
    if (closed) {
      throw new LedgerClosed("The ledger pool is closed");
    }
    const signal = AbortSignal.timeout(timeoutMs);
    await slot(signal);
    let client: pg.PoolClient | undefined;
    let backend: Backend | undefined;
    try {
      const connecting = pool.connect();
      connecting.then(
        (late) => {
          if (signal.aborted && late !== client) {
            late.release(true);
          }
        },
        () => undefined,
      );
      client = await within(connecting, signal);
      backend = await within(backendOf(client), signal);
      const result = await within(work(client), signal);
      client.release();
      return result;
    } catch (error) {
      if (backend && !(error instanceof pg.DatabaseError)) {
        const given = backend;
        ending = ending.then(() => endBackend(databaseURL, given));
        onGivenUp(ending);
      }
      client?.release(true);
      throw error;
    } finally {
      free();
    }
  };

  const close = () => {
    closed = true;
    return pool.end();
  };

  return { run, close };
}
