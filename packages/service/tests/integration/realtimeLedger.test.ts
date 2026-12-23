import { randomBytes, randomUUID } from "node:crypto";
import { connect, createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { LedgerClosed, createLedgerConnections } from "../../src/ledgerConnections.js";
import type { LedgerConnections } from "../../src/ledgerConnections.js";
import { createDictationLedger, createLedgerCorrections } from "../../src/realtimeLedger.js";
import type { DictationLedger, LedgerIdentity } from "../../src/realtimeLedger.js";
import type { UsageScope } from "../../src/usageLedger.js";
import { databaseURL } from "../helpers/stack.js";

let database: pg.Pool;
let connections: LedgerConnections;
let scope: UsageScope;

beforeAll(async () => {
  database = new pg.Pool({ connectionString: databaseURL, max: 2 });
  connections = createLedgerConnections(databaseURL, 2);
  const organizationID = randomUUID();
  await database.query("INSERT INTO organizations (organization_id, name, monthly_token_limit) VALUES ($1, 'Realtime ledger', 1000)", [organizationID]);
  const endUserHash = randomBytes(32);
  scope = { organizationID, assistantID: randomUUID(), endUserHash, endUserKey: randomBytes(32), browserKeyDigest: null, holderHash: endUserHash, usageGroupHash: null };
});

afterAll(async () => {
  await database.query("DELETE FROM organizations WHERE organization_id = $1", [scope.organizationID]);
  await connections.close();
  await database.end();
});

function dictationLedger(ledgerConnections: LedgerConnections, identity: LedgerIdentity, now?: () => number): DictationLedger {
  return createDictationLedger(ledgerConnections, createLedgerCorrections(ledgerConnections, () => undefined), identity, now);
}

function ledgerFor(now?: () => number) {
  return dictationLedger(connections, { scope, modelID: "voxtral-mini-4b-realtime", dictationKey: randomUUID(), acceptanceID: randomUUID() }, now);
}

async function rowsOf(): Promise<{ seconds: string; model_id: string; created_hour: boolean }[]> {
  const { rows } = await database.query<{ seconds: string; model_id: string; created_hour: boolean }>(
    "SELECT seconds::text, model_id, date_trunc('hour', created_at) = date_trunc('hour', now()) AS created_hour FROM usage_records WHERE organization_id = $1 AND kind = 'dictation' ORDER BY created_at",
    [scope.organizationID],
  );
  return rows;
}

async function tcpProxy(target: URL) {
  const sockets = new Set<Socket>();
  const server = createServer((incoming) => {
    const outgoing = connect(Number(target.port), target.hostname);
    const drop = () => {
      incoming.destroy();
      outgoing.destroy();
    };
    for (const socket of [incoming, outgoing]) {
      sockets.add(socket);
      socket.on("error", drop);
      socket.on("close", drop);
    }
    incoming.pipe(outgoing);
    outgoing.pipe(incoming);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = new URL(target);
  url.port = String((server.address() as AddressInfo).port);
  return {
    url: url.toString(),
    cut: () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      sockets.clear();
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

describe("the ledger of a realtime dictation", () => {
  it("reserves whole seconds in the database's hour, raises the row's total, and sets its exact total at the end", async () => {
    await database.query("DELETE FROM usage_records WHERE organization_id = $1", [scope.organizationID]);
    const ledger = ledgerFor();
    await ledger.reserve(1_000);
    await ledger.reserve(3_000);
    expect(await rowsOf()).toEqual([{ seconds: "3.000", model_id: "voxtral-mini-4b-realtime", created_hour: true }]);
    await ledger.close(2_400);
    expect(await rowsOf()).toEqual([{ seconds: "2.400", model_id: "voxtral-mini-4b-realtime", created_hour: true }]);
  });

  it("keeps the database's hour when this clock expects the next one, and never lowers a total with a write tried again", async () => {
    await database.query("DELETE FROM usage_records WHERE organization_id = $1", [scope.organizationID]);
    const ledger = ledgerFor(() => Date.now() + 3_600_000);
    await ledger.reserve(2_000);
    await database.query("UPDATE usage_records SET seconds = 9 WHERE organization_id = $1", [scope.organizationID]);
    await ledger.reserve(4_000);
    expect(await rowsOf()).toEqual([{ seconds: "9.000", model_id: "voxtral-mini-4b-realtime", created_hour: true }]);
  });

  it("ends on the server the backend of a statement it gave up on", async () => {
    let ended: Promise<void> | undefined;
    let pid: number | undefined;
    const sleeping = async (client: pg.PoolClient) => {
      pid = (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid;
      return client.query("SELECT pg_sleep(1.5)");
    };
    await expect(
      connections.run(sleeping, 300, (backendEnded) => {
        ended = backendEnded;
      }),
    ).rejects.toThrow("took too long");
    expect(ended).toBeDefined();
    await ended;
    expect(pid).toBeDefined();
    const { rowCount } = await database.query("SELECT 1 FROM pg_stat_activity WHERE pid = $1", [pid]);
    expect(rowCount).toBe(0);
  });

  it("ends the backends of two writes given up together, one after the other, and refuses work once closed", async () => {
    const pair = createLedgerConnections(databaseURL, 2);
    const pids: number[] = [];
    const endings: Promise<void>[] = [];
    const sleeping = async (client: pg.PoolClient) => {
      pids.push((await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid ?? 0);
      return client.query("SELECT pg_sleep(1.5)");
    };
    const given = [0, 1].map(() => pair.run(sleeping, 300, (ended) => void endings.push(ended)).catch(() => undefined));
    await Promise.all(given);
    expect(endings).toHaveLength(2);
    await Promise.all(endings);
    const { rowCount } = await database.query("SELECT 1 FROM pg_stat_activity WHERE pid = ANY($1)", [pids]);
    expect(rowCount).toBe(0);
    await pair.close();
    await expect(pair.run((client) => client.query("SELECT 1"), 2_000, () => undefined)).rejects.toBeInstanceOf(LedgerClosed);
  });

  it("survives an error on the connection that ends a given-up backend", async () => {
    const connects = vi.spyOn(pg.Client.prototype, "connect");
    const sleeping = (client: pg.PoolClient) => {
      connects.mockClear();
      return client.query("SELECT pg_sleep(1.5)");
    };
    let ended: Promise<void> | undefined;
    await expect(connections.run(sleeping, 300, (backendEnded) => void (ended = backendEnded))).rejects.toThrow("took too long");
    await ended;
    const [ending] = connects.mock.contexts as pg.Client[];
    connects.mockRestore();
    expect(ending).toBeDefined();
    expect(() => ending?.emit("error", new Error("connection reset"))).not.toThrow();
  });

  it("survives a connection lost during a reservation, and sets the exact total only once the lost statement can no longer land", { timeout: 30_000 }, async () => {
    await database.query("DELETE FROM usage_records WHERE organization_id = $1", [scope.organizationID]);
    const proxy = await tcpProxy(new URL(databaseURL));
    const proxied = createLedgerConnections(proxy.url, 2);
    const blocker = await database.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT 1 FROM organizations WHERE organization_id = $1 FOR UPDATE", [scope.organizationID]);
      const blockerPID = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid;
      const ledger = dictationLedger(proxied, { scope, modelID: "voxtral-mini-4b-realtime", dictationKey: randomUUID(), acceptanceID: randomUUID() });
      const reserving = ledger.reserve(1_000).catch((error: unknown) => error);
      await vi.waitFor(async () => {
        const { rowCount } = await database.query("SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [blockerPID]);
        expect(rowCount).toBe(1);
      });
      proxy.cut();
      await ledger.close(0);
      expect(await reserving).toBeInstanceOf(Error);
      await blocker.query("COMMIT");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await rowsOf()).toEqual([]);
    } finally {
      await blocker.query("ROLLBACK").catch(() => undefined);
      blocker.release();
      await proxied.close();
      await proxy.close();
    }
  });

  it("takes a write given up while it waits out of the queue, so it never gets a connection", async () => {
    const single = createLedgerConnections(databaseURL, 1);
    const holding = single.run((client) => client.query("SELECT pg_sleep(0.4)"), 2_000, () => undefined);
    let ran = false;
    await expect(
      single.run(
        async (client) => {
          ran = true;
          return client.query("SELECT 1");
        },
        100,
        () => undefined,
      ),
    ).rejects.toThrow("waited too long");
    await holding;
    await expect(single.run((client) => client.query("SELECT 1"), 2_000, () => undefined)).resolves.toMatchObject({ rowCount: 1 });
    expect(ran).toBe(false);
    await single.close();
  });
});
