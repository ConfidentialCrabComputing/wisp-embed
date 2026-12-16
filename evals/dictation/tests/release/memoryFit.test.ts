import { describe, expect, it } from "vitest";
import { capacityOf, leastSquares, ledgerPoolSizeOf, organizationsFor, otherLimits, pool, textDeltas } from "../../src/release/memoryFit.js";

const charged = 992_768;

describe("the least-squares slope", () => {
  it("finds the slope and intercept of points on a line", () => {
    expect(leastSquares([0, 25, 50, 100].map((x) => ({ x, y: 1000 + 7 * x })))).toEqual({ slope: 7, intercept: 1000 });
  });

  it("fits repeated ramps with noise", () => {
    const line = leastSquares([
      { x: 0, y: 10 },
      { x: 0, y: 12 },
      { x: 10, y: 30 },
      { x: 10, y: 32 },
    ]);
    expect(line.slope).toBeCloseTo(2);
    expect(line.intercept).toBeCloseTo(11);
  });

  it("refuses a single ramp", () => {
    expect(() => leastSquares([{ x: 5, y: 1 }])).toThrow("two distinct ramps");
    expect(() => leastSquares([{ x: 5, y: 1 }, { x: 5, y: 2 }])).toThrow("two distinct ramps");
  });
});

describe("the published capacity", () => {
  it("gives a quarter of the machine to the service and an eighth of that to an Organization", () => {
    expect(capacityOf(4, charged)).toEqual({ machineGigabytes: 4, shareBytes: 2 ** 30, partBytes: 2 ** 27, perService: 1081, perOrganization: 135 });
    expect(capacityOf(8, charged)).toMatchObject({ perService: 2163, perOrganization: 270 });
    expect(capacityOf(16, charged)).toMatchObject({ perService: 4326, perOrganization: 540 });
  });
});

describe("the ramp's Organizations", () => {
  it("splits the units so that no Organization passes its start burst", () => {
    expect(organizationsFor(0, 2, 120)).toBe(0);
    expect(organizationsFor(60, 2, 120)).toBe(1);
    expect(organizationsFor(100, 2, 120)).toBe(2);
    expect(() => organizationsFor(1, 2, 1)).toThrow("cannot hold one unit");
  });
});

describe("the other limits", () => {
  it("derives the dictations each limit allows", () => {
    const rows = otherLimits({
      startRates: { endUser: { burst: 6, perSecond: 0.1 }, organization: { burst: 120, perSecond: 2 }, provider: { burst: 600, perSecond: 10 } },
      maxOpenResponses: 4000,
      maxSmallPendingUploads: 512,
      smallUploadBytes: 65_536,
      ledgerPoolSize: 4,
      catchUpInFlight: 16,
    });
    expect(rows.map((row) => [row.name, row.dictations])).toEqual([
      ["MAX_OPEN_RESPONSES, steady", 4000],
      ["MAX_OPEN_RESPONSES, all in catch-up", 235],
      ["MAX_SMALL_PENDING_UPLOADS, all in catch-up", 32],
      ["ledger pool", undefined],
      ["starts per End User", undefined],
      ["starts per Organization", 120],
      ["starts per service (provider)", 600],
    ]);
  });

  it("reads the ledger pool size from the service's source", () => {
    expect(ledgerPoolSizeOf("const other = 1;\nconst ledgerPoolSize = 4;\n")).toBe(4);
    expect(() => ledgerPoolSizeOf("const pool = 4;")).toThrow("not found");
  });
});

describe("the worst-case text", () => {
  it("stays under the text cap in UTF-8 and is held as a two-byte string", () => {
    const text = textDeltas(16_384, 1024).join("");
    const utf8Bytes = new TextEncoder().encode(text).byteLength;
    expect(utf8Bytes).toBeLessThan(16_384 - 1024);
    expect(utf8Bytes).toBeGreaterThan(16_384 - 1024 - 70);
    expect(text).toMatch(/ж/);
    expect(text.length * 2).toBeGreaterThan(30_000);
  });
});

describe("the work pool", () => {
  it("runs every index once with at most limit at a time", async () => {
    const seen: number[] = [];
    let running = 0;
    let most = 0;
    await pool(10, 3, async (index) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      seen.push(index);
      running -= 1;
    });
    expect(seen.sort((left, right) => left - right)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(most).toBe(3);
  });
});
