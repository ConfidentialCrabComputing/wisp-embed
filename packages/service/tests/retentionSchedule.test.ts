import type pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPool } from "../src/database.js";
import type { Queryable } from "../src/database.js";
import { startRetentionSweeps, sweepPoolOptions } from "../src/retentionSweep.js";
import type { RetentionSweeps, SweepDatabase } from "../src/retentionSweep.js";
import { createKeyring } from "../src/rootKey.js";
import { rootKey } from "./helpers/stack.js";

const keyring = createKeyring(rootKey);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
});

afterEach(() => {
  vi.useRealTimers();
});

function sweepsWaiting(wait: () => Promise<unknown>, intervalMs: number): { starts: number[]; sweeps: RetentionSweeps } {
  const starts: number[] = [];
  const query = (async (text: string) => {
    if (text.includes("FROM assistants a")) {
      starts.push(performance.now());
      await wait();
    }
    return { rows: [], rowCount: 0 };
  }) as Queryable["query"];
  const emptyDatabase: SweepDatabase = {
    query,
    connect: (async () => ({ query, release: () => undefined })) as unknown as pg.Pool["connect"],
  };
  return { starts, sweeps: startRetentionSweeps(emptyDatabase, keyring, intervalMs, () => undefined) };
}

function barrier(): { wait: () => Promise<void>; release: () => void } {
  let release: () => void = () => undefined;
  const blocked = new Promise<void>((resolve) => (release = resolve));
  return { wait: () => blocked, release: () => release() };
}

describe("the sweep schedule", () => {
  it("runs on a connection of its own, bounded on the database side first and on the client side after it", async () => {
    const pool = createPool("postgres://127.0.0.1:1/unused", sweepPoolOptions);
    expect([pool.options.max, pool.options.statement_timeout, pool.options.query_timeout]).toEqual([1, 120_000, 130_000]);
    await pool.end();
  });

  it("never overlaps a sweep that outlasts the interval, and starts the next one as soon as it ends", async () => {
    const { wait, release } = barrier();
    const { starts, sweeps } = sweepsWaiting(wait, 1_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(starts).toEqual([0]);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(starts).toEqual([0, 5_000]);
    await sweeps.stop();
  });

  it("waits, when stopped, for the sweep under way, and starts none after it", async () => {
    const { wait, release } = barrier();
    const { starts, sweeps } = sweepsWaiting(wait, 10);
    await vi.advanceTimersByTimeAsync(0);
    let stopped = false;
    const stopping = sweeps.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stopped).toBe(false);
    release();
    await stopping;
    await vi.advanceTimersByTimeAsync(1_000);
    expect([stopped, starts]).toEqual([true, [0]]);
  });

  it("starts each sweep the interval after the previous one started, not after it ended", async () => {
    const { starts, sweeps } = sweepsWaiting(() => new Promise((resolve) => setTimeout(resolve, 500)), 600);
    await vi.advanceTimersByTimeAsync(1_900);
    const stopping = sweeps.stop();
    await vi.advanceTimersByTimeAsync(500);
    await stopping;
    expect(starts).toEqual([0, 600, 1_200, 1_800]);
  });
});
