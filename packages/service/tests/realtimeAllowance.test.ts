import type pg from "pg";
import { describe, expect, it } from "vitest";
import type { LedgerConnections } from "../src/ledgerConnections.js";
import { withAllowance } from "../src/realtimeAllowance.js";
import type { DictationLedger } from "../src/realtimeLedger.js";

interface Row {
  operationID: string;
  day: string;
  seconds: number;
}

interface Journal {
  day: string;
  rows: Row[];
  others: number;
  failNext: number;
  loseNext: number;
  failSettle: boolean;
  takes: number;
}

function journal(): Journal {
  return { day: "2026-12-21", rows: [], others: 0, failNext: 0, loseNext: 0, failSettle: false, takes: 0 };
}

function connections(state: Journal): LedgerConnections {
  const query = (text: string, values: unknown[] = []) => {
    if (text.startsWith("SELECT (now()")) {
      return { rows: [{ day: state.day, retryAt: new Date(`${state.day}T00:00:00.000Z`) }] };
    }
    if (text.includes("FROM dictation_usage WHERE assistant_id")) {
      const day = values[1];
      const mine = state.rows.find((row) => row.operationID === values[2] && row.day === day);
      return { rows: [{ others: state.others, mine: mine?.seconds ?? 0 }] };
    }
    if (text.startsWith("INSERT INTO dictation_usage")) {
      state.takes += 1;
      const [, , day, operationID, seconds] = values as [string, string, string, string, number];
      const row = state.rows.find((each) => each.operationID === operationID && each.day === day);
      if (row) {
        row.seconds = Math.max(row.seconds, seconds);
      } else {
        state.rows.push({ operationID, day, seconds });
      }
      return { rows: [] };
    }
    if (text.includes("NOT (day = ANY(")) {
      const [operationID, days] = values as [string, string[]];
      for (const row of state.rows.filter((each) => each.operationID === operationID && !days.includes(each.day))) {
        row.seconds = 0;
      }
      return { rows: [] };
    }
    if (text.startsWith("UPDATE dictation_usage")) {
      if (state.failSettle) {
        throw new Error("settle failed");
      }
      const row = state.rows.find((each) => each.operationID === values[0] && each.day === values[1]);
      if (row) {
        row.seconds = values[2] as number;
      }
    }
    return { rows: [] };
  };
  return {
    run: async (work) => {
      if (state.failNext > 0) {
        state.failNext -= 1;
        throw new Error("ledger connection lost");
      }
      const answer = await work({ query: async (text: string, values?: unknown[]) => query(text, values) } as unknown as pg.PoolClient);
      if (state.loseNext > 0) {
        state.loseNext -= 1;
        throw new Error("answer lost");
      }
      return answer;
    },
    close: () => Promise.resolve(),
  };
}

function inner() {
  const reserved: number[] = [];
  const closed: number[] = [];
  const ledger: DictationLedger = {
    reserve: (throughMs) => {
      reserved.push(throughMs);
      return Promise.resolve();
    },
    forwarded: () => undefined,
    close: (forwardedMs) => {
      closed.push(forwardedMs);
      return Promise.resolve();
    },
  };
  return { ledger, reserved, closed };
}

const scope = { organizationID: "o", assistantID: "a", endUserHash: Buffer.alloc(32), endUserKey: Buffer.alloc(32), usageGroupHash: null };

function allowance(state: Journal, limit: { value: number | undefined }) {
  const wrapped = inner();
  const ledger = withAllowance(wrapped.ledger, { connections: connections(state), scope, acceptanceID: "acc", limit: () => limit.value });
  return { ...wrapped, ledger };
}

describe("a realtime dictation under the daily allowance", () => {
  it("reserves as asked and takes nothing without a limit", async () => {
    const state = journal();
    const { ledger, reserved } = allowance(state, { value: undefined });
    expect(await ledger.reserve(3_000)).toEqual({ throughMs: 3_000 });
    expect(reserved).toEqual([3_000]);
    expect(state.rows).toEqual([]);
  });

  it("holds whole seconds as one total, grants what the others leave, and gives the reset when it grants less", async () => {
    const state = journal();
    state.others = 8;
    const { ledger, reserved } = allowance(state, { value: 10 });
    expect(await ledger.reserve(1_000)).toEqual({ throughMs: 1_000 });
    expect(await ledger.reserve(3_000)).toEqual({ throughMs: 2_000, retryAt: "2026-12-21T00:00:00.000Z" });
    expect(await ledger.reserve(3_000)).toEqual({ throughMs: 2_000, retryAt: "2026-12-21T00:00:00.000Z" });
    expect(reserved).toEqual([1_000, 2_000]);
    expect(state.rows).toEqual([{ operationID: "acc", day: "2026-12-21", seconds: 2 }]);
  });

  it("tries a take again after a lost connection and counts it once", async () => {
    const state = journal();
    state.failNext = 2;
    const { ledger } = allowance(state, { value: 10 });
    expect(await ledger.reserve(2_000)).toEqual({ throughMs: 2_000 });
    expect(state.rows).toEqual([{ operationID: "acc", day: "2026-12-21", seconds: 2 }]);
    state.failNext = 3;
    await expect(ledger.reserve(4_000)).rejects.toThrow("ledger connection lost");
  });

  it("keeps one total per UTC day across midnight, and on close sets each day to the seconds forwarded in it", async () => {
    const state = journal();
    const { ledger, closed } = allowance(state, { value: 10 });
    expect(await ledger.reserve(3_000)).toEqual({ throughMs: 3_000 });
    state.day = "2026-12-22";
    expect(await ledger.reserve(5_000)).toEqual({ throughMs: 5_000 });
    expect(state.rows).toEqual([
      { operationID: "acc", day: "2026-12-21", seconds: 3 },
      { operationID: "acc", day: "2026-12-22", seconds: 2 },
    ]);
    await ledger.close(3_400);
    expect(closed).toEqual([3_400]);
    expect(state.rows).toEqual([
      { operationID: "acc", day: "2026-12-21", seconds: 3 },
      { operationID: "acc", day: "2026-12-22", seconds: 1 },
    ]);
  });

  it("gives back every unforwarded second, and keeps the hold when that write fails", async () => {
    const state = journal();
    const { ledger } = allowance(state, { value: 10 });
    await ledger.reserve(4_000);
    await ledger.close(0);
    expect(state.rows).toEqual([{ operationID: "acc", day: "2026-12-21", seconds: 0 }]);
    const failing = journal();
    failing.failSettle = true;
    const second = allowance(failing, { value: 10 });
    await second.ledger.reserve(4_000);
    await second.ledger.close(1_000);
    expect(failing.rows).toEqual([{ operationID: "acc", day: "2026-12-21", seconds: 4 }]);
  });

  it("closes the ledger at once, stops a reservation under way, and gives back what it took", async () => {
    const state = journal();
    const order: string[] = [];
    const base = inner();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = connections(state);
    const gated: LedgerConnections = { run: async (work, timeoutMs, onGivenUp) => held.then(() => slow.run(work, timeoutMs, onGivenUp)), close: slow.close };
    const ledger = withAllowance(
      { ...base.ledger, reserve: (throughMs) => base.ledger.reserve(throughMs).then(() => void order.push(`reserve ${throughMs}`)), close: (forwardedMs) => base.ledger.close(forwardedMs).then(() => void order.push(`close ${forwardedMs}`)) },
      { connections: gated, scope, acceptanceID: "acc", limit: () => 10 },
    );
    const reserving = ledger.reserve(2_000);
    const closing = ledger.close(0);
    release();
    await Promise.all([reserving, closing]);
    expect(order).toEqual(["close 0"]);
    expect(state.rows).toEqual([{ operationID: "acc", day: "2026-12-21", seconds: 0 }]);
  });

  it("gives back unforwarded seconds while the usage ledger's own close still waits", async () => {
    const state = journal();
    const base = inner();
    const ledger = withAllowance({ ...base.ledger, close: () => new Promise<void>(() => undefined) }, { connections: connections(state), scope, acceptanceID: "acc", limit: () => 10 });
    await ledger.reserve(4_000);
    void ledger.close(1_200);
    await new Promise((resolve) => setImmediate(resolve));
    expect(state.rows).toEqual([{ operationID: "acc", day: "2026-12-21", seconds: 2 }]);
  });

  it("still gives back unforwarded seconds when the usage ledger's own close fails", async () => {
    const state = journal();
    const base = inner();
    const ledger = withAllowance({ ...base.ledger, close: () => Promise.reject(new Error("close failed")) }, { connections: connections(state), scope, acceptanceID: "acc", limit: () => 10 });
    await ledger.reserve(4_000);
    await expect(ledger.close(1_200)).rejects.toThrow("close failed");
    expect(state.rows).toEqual([{ operationID: "acc", day: "2026-12-21", seconds: 2 }]);
  });

  it("gives back a take whose every answer was lost, on the days it never learned", async () => {
    const state = journal();
    const ledger = withAllowance(inner().ledger, { connections: connections(state), scope, acceptanceID: "acc", limit: () => 10 });
    state.loseNext = 3;
    await expect(ledger.reserve(6_000)).rejects.toThrow("answer lost");
    expect(state.rows).toEqual([{ operationID: "acc", day: "2026-12-21", seconds: 6 }]);
    await ledger.close(0);
    expect(state.rows).toEqual([{ operationID: "acc", day: "2026-12-21", seconds: 0 }]);
  });

  it("counts the audio reserved before a limit was set but forwarded after it", async () => {
    const state = journal();
    const limit: { value: number | undefined } = { value: undefined };
    const { ledger } = allowance(state, limit);
    await ledger.reserve(3_000);
    ledger.forwarded(1_000);
    limit.value = 10;
    expect(await ledger.reserve(3_000)).toEqual({ throughMs: 3_000 });
    expect(state.rows).toEqual([{ operationID: "acc", day: "2026-12-21", seconds: 2 }]);
  });

  it("keeps the seconds forwarded under a limit when the limit is removed and the dictation fails before forwarding more", async () => {
    const state = journal();
    const limit: { value: number | undefined } = { value: 10 };
    const { ledger } = allowance(state, limit);
    await ledger.reserve(2_000);
    ledger.forwarded(2_000);
    limit.value = undefined;
    await ledger.reserve(3_000);
    await ledger.close(2_000);
    expect(state.rows).toEqual([{ operationID: "acc", day: "2026-12-21", seconds: 2 }]);
  });

  it("takes at the close the audio forwarded under a limit set while earlier reserved audio still covered it", async () => {
    const state = journal();
    const limit: { value: number | undefined } = { value: undefined };
    const { ledger } = allowance(state, limit);
    await ledger.reserve(5_000);
    ledger.forwarded(1_000);
    limit.value = 3;
    ledger.forwarded(2_000);
    ledger.forwarded(5_000);
    await ledger.close(5_000);
    expect(state.rows).toEqual([{ operationID: "acc", day: "2026-12-21", seconds: 3 }]);
  });

  it("waits for a write it gave up on to end before it settles, so a late commit is given back", async () => {
    const state = journal();
    const base = connections(state);
    let endBackend: () => void = () => undefined;
    const ended = new Promise<void>((resolve) => {
      endBackend = resolve;
    });
    let givenUp = 0;
    const timingOut: LedgerConnections = {
      run: async (work, timeoutMs, onGivenUp) => {
        if (givenUp < 3) {
          givenUp += 1;
          onGivenUp(ended);
          throw new Error("statement timeout");
        }
        return base.run(work, timeoutMs, onGivenUp);
      },
      close: base.close,
    };
    const ledger = withAllowance(inner().ledger, { connections: timingOut, scope, acceptanceID: "acc", limit: () => 10 });
    await expect(ledger.reserve(6_000)).rejects.toThrow("statement timeout");
    const closing = ledger.close(0);
    await new Promise((resolve) => setImmediate(resolve));
    state.rows.push({ operationID: "acc", day: "2026-12-21", seconds: 6 });
    endBackend();
    await closing;
    expect(state.rows).toEqual([{ operationID: "acc", day: "2026-12-21", seconds: 0 }]);
  });

  it("follows a limit a Member sets, lowers or removes while the dictation is live", async () => {
    const state = journal();
    const limit: { value: number | undefined } = { value: undefined };
    const { ledger, reserved } = allowance(state, limit);
    expect(await ledger.reserve(1_000)).toEqual({ throughMs: 1_000 });
    ledger.forwarded(1_000);
    limit.value = 2;
    expect(await ledger.reserve(4_000)).toEqual({ throughMs: 3_000, retryAt: "2026-12-21T00:00:00.000Z" });
    limit.value = 1;
    expect(await ledger.reserve(4_000)).toEqual({ throughMs: 3_000, retryAt: "2026-12-21T00:00:00.000Z" });
    limit.value = undefined;
    expect(await ledger.reserve(5_000)).toEqual({ throughMs: 5_000 });
    expect(reserved).toEqual([1_000, 3_000, 5_000]);
    expect(state.rows).toEqual([{ operationID: "acc", day: "2026-12-21", seconds: 2 }]);
  });
});
