import { randomBytes } from "node:crypto";
import type pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LedgerClosed } from "../src/ledgerConnections.js";
import type { LedgerConnections } from "../src/ledgerConnections.js";
import { createDictationLedger, createLedgerCorrections, secondsText } from "../src/realtimeLedger.js";
import type { DictationLedger, LedgerIdentity } from "../src/realtimeLedger.js";

interface Statement {
  text: string;
  values: unknown[];
}

const hourMs = 3_600_000;
const endUserHash = randomBytes(32);
const scope = { organizationID: "o", assistantID: "a", endUserHash, endUserKey: randomBytes(32), browserKeyDigest: null, holderHash: endUserHash, usageGroupHash: null };

function dictationLedger(connections: LedgerConnections, identity: LedgerIdentity, now?: () => number): DictationLedger {
  return createDictationLedger(connections, createLedgerCorrections(connections, () => undefined), identity, now);
}

function fakeConnections(databaseHour: () => number, statements: Statement[], failures: { count: number } = { count: 0 }): LedgerConnections {
  return {
    run: async (work) => {
      const client = {
        query: (text: string, values: unknown[]) => {
          statements.push({ text, values });
          if (failures.count > 0) {
            failures.count -= 1;
            return Promise.reject(new Error("refused"));
          }
          if (text.startsWith("UPDATE")) {
            return Promise.resolve({ rows: [], rowCount: 1 });
          }
          const index = [0, 1, 2].find((each) => Date.parse(String(values[each * 3])) === databaseHour());
          if (index === undefined) {
            return Promise.resolve({ rows: [], rowCount: 0 });
          }
          return Promise.resolve({ rows: [{ rowID: values[index * 3 + 1] }], rowCount: 1 });
        },
      };
      return work(client as unknown as pg.PoolClient);
    },
    close: () => Promise.resolve(),
  };
}

function reservations(statements: Statement[]): string[][] {
  return statements.filter((statement) => statement.text.startsWith("WITH")).map((statement) => [0, 1, 2].map((index) => String(statement.values[index * 3 + 2])));
}

function closings(statements: Statement[]): [string, string][] {
  return statements.filter((statement) => statement.text.startsWith("UPDATE")).map((statement) => [String(statement.values[0]), String(statement.values[1])]);
}

describe("the hourly rows of a realtime dictation", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes milliseconds exactly", () => {
    expect([secondsText(0), secondsText(1_400), secondsText(61_005)]).toEqual(["0.000", "1.400", "61.005"]);
  });

  it("starts a new row in a new hour, counts audio in the hour of its reservation and closes each row with its exact total", async () => {
    const statements: Statement[] = [];
    let hour = 10 * hourMs;
    const ledger = dictationLedger(fakeConnections(() => hour, statements), { scope, modelID: "m", dictationKey: "k", acceptanceID: "x" }, () => hour + 1_000);
    await ledger.reserve(2_000);
    await ledger.reserve(5_000);
    hour += hourMs;
    await ledger.reserve(7_000);
    expect(reservations(statements)).toEqual([
      ["2.000", "2.000", "2.000"],
      ["3.000", "5.000", "3.000"],
      ["7.000", "2.000", "2.000"],
    ]);
    ledger.forwarded(4_800);
    expect(closings(statements)).toEqual([]);
    ledger.forwarded(5_000);
    await ledger.close(6_200);
    const [first, second] = statements.filter((statement) => statement.text.startsWith("WITH")).map((statement) => statement.values);
    const firstRow = String(first?.[4]);
    const secondRow = String(second?.[7]);
    expect(closings(statements)).toEqual([
      [firstRow, "5.000"],
      [secondRow, "1.200"],
    ]);
    expect(firstRow).not.toBe(secondRow);
  });

  it("tries a failed reservation again for 3 more seconds, then gives up", async () => {
    const statements: Statement[] = [];
    let clock = 0;
    const failures = { count: 2 };
    const ledger = dictationLedger(fakeConnections(() => 0, statements, failures), { scope, modelID: "m", dictationKey: "k", acceptanceID: "x" }, () => (clock += 250));
    await ledger.reserve(1_000);
    expect(reservations(statements)).toHaveLength(3);
    failures.count = 1_000;
    const before = statements.length;
    await expect(ledger.reserve(2_000)).rejects.toThrow("refused");
    expect(statements.length - before).toBeGreaterThan(2);
  });

  it("gives up a reservation whose tries all time out within 5 seconds, each try timed out by the time left", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    const timeouts: number[] = [];
    const timingOut: LedgerConnections = {
      run: async (_work, timeoutMs) => {
        timeouts.push(timeoutMs);
        await new Promise((resolve) => setTimeout(resolve, timeoutMs));
        throw new Error("timed out");
      },
      close: () => Promise.resolve(),
    };
    const ledger = dictationLedger(timingOut, { scope, modelID: "m", dictationKey: "k", acceptanceID: "x" }, Date.now);
    const started = Date.now();
    let rejectedAt = 0;
    const outcome = expect(ledger.reserve(1_000).finally(() => (rejectedAt = Date.now()))).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(10_000);
    await outcome;
    expect(timeouts).toEqual([2_000, 2_000, 600]);
    expect(rejectedAt - started).toBe(5_000);
  });

  it("sets to 0 at the end every row a failed reservation may have written, and stops a closing once the pool is closed", async () => {
    const statements: Statement[] = [];
    let clock = 0;
    const failures = { count: 1_000 };
    const identity = { scope, modelID: "m", dictationKey: "k", acceptanceID: "x" };
    const ledger = dictationLedger(fakeConnections(() => 0, statements, failures), identity, () => (clock += 1_000));
    await expect(ledger.reserve(1_000)).rejects.toThrow("refused");
    failures.count = 0;
    const candidates = new Set(statements.filter((statement) => statement.text.startsWith("WITH")).flatMap((statement) => [1, 4, 7].map((index) => String(statement.values[index]))));
    await ledger.close(0);
    expect(new Set(closings(statements).map(([rowID]) => rowID))).toEqual(candidates);
    expect(closings(statements).every(([, seconds]) => seconds === "0.000")).toBe(true);
    let attempts = 0;
    const closed: LedgerConnections = {
      run: () => {
        attempts += 1;
        return Promise.reject(new LedgerClosed("closed"));
      },
      close: () => Promise.resolve(),
    };
    const stopping = dictationLedger(closed, identity, () => (clock += 1_000));
    await expect(stopping.reserve(1_000)).rejects.toThrow("closed");
    await stopping.close(0);
    expect(attempts).toBeLessThan(10);
  });

  it("keeps the exact totals that closings could not write and tries them again, one at a time, until the database is back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const statements: Statement[] = [];
    const failures = { count: 0 };
    const hour = 10 * hourMs;
    const inner = fakeConnections(() => hour, statements, failures);
    let running = 0;
    let mostRunning = 0;
    const slow: LedgerConnections = {
      ...inner,
      run: async (work, timeoutMs, onGivenUp) => {
        running += 1;
        mostRunning = Math.max(mostRunning, running);
        try {
          await new Promise((resolve) => setTimeout(resolve, 100));
          return await inner.run(work, timeoutMs, onGivenUp);
        } finally {
          running -= 1;
        }
      },
    };
    const waiting: number[] = [];
    const corrections = createLedgerCorrections(slow, (record) => waiting.push(record.waiting));
    const ledgers = ["x", "y"].map((acceptanceID) => createDictationLedger(slow, corrections, { scope, modelID: "m", dictationKey: "k", acceptanceID }, () => hour + 1_000));
    const reserving = Promise.all(ledgers.map((ledger) => ledger.reserve(1_000)));
    await vi.advanceTimersByTimeAsync(100);
    await reserving;
    failures.count = 1_000;
    const closing = Promise.all(ledgers.map((ledger) => ledger.close(200)));
    await vi.advanceTimersByTimeAsync(100);
    mostRunning = 0;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(waiting.at(-1)).toBe(2);
    failures.count = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    await closing;
    expect(closings(statements).slice(-2).map(([, seconds]) => seconds)).toEqual(["0.200", "0.200"]);
    expect(mostRunning).toBe(1);
    expect(waiting).toEqual([1, 2, 1, 0]);
  });

  it("gives each dictation its own row IDs, even for the same dictation and hour", async () => {
    const first: Statement[] = [];
    const second: Statement[] = [];
    const identity = { scope, modelID: "m", dictationKey: "k", acceptanceID: "x" };
    await dictationLedger(fakeConnections(() => 0, first), identity, () => 0).reserve(1_000);
    await dictationLedger(fakeConnections(() => 0, second), identity, () => 0).reserve(1_000);
    expect(first[0]?.values[4]).not.toBe(second[0]?.values[4]);
    expect(String(first[0]?.values[4])).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("waits for a reservation in progress before the exact total, so the reserved total never lands after it", async () => {
    const statements: Statement[] = [];
    const hour = 10 * hourMs;
    const inner = fakeConnections(() => hour, statements);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gated: LedgerConnections = { ...inner, run: async (work, timeoutMs, onGivenUp) => {
      await gate;
      return inner.run(work, timeoutMs, onGivenUp);
    } };
    const ledger = dictationLedger(gated, { scope, modelID: "m", dictationKey: "k", acceptanceID: "x" }, () => hour + 1_000);
    const reserving = ledger.reserve(5_000);
    const closing = ledger.close(1_000);
    release();
    await Promise.all([reserving, closing]);
    expect(statements.map((statement) => statement.text.slice(0, 4))).toEqual(["WITH", "UPDA"]);
    expect(closings(statements).map(([, seconds]) => seconds)).toEqual(["1.000"]);
  });
});
