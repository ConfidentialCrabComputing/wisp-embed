import { describe, expect, it } from "vitest";
import { maxMessageBytes } from "@usewisp/embed-protocol/turn";
import { liveDictationBytes } from "../src/realtimeDictations.js";
import { createRealtimeMemory } from "../src/realtimeMemory.js";
import { createStartLimits, defaultStartRates } from "../src/realtimeStartLimits.js";

const total = 32_000;

describe("realtime memory", () => {
  it("counts a live dictation at 1.7 MB at the largest room, as the release measures found", () => {
    expect(liveDictationBytes(maxMessageBytes)).toBe(1_700_000);
    expect(liveDictationBytes(0)).toBe(1_700_000 - 2 * maxMessageBytes);
  });

  it("gives realtime a quarter of the memory and an Organization at most an eighth of that, never dropping a live dictation", () => {
    const memory = createRealtimeMemory(total, () => undefined);
    expect(memory.admitLive("a", "a1", 1_000)).toBe(true);
    expect(memory.admitLive("a", "a2", 1)).toBe(false);
    memory.release("a1");
    expect(memory.admitLive("a", "a2", 1_000)).toBe(true);
  });

  it("drops an Organization's own oldest kept texts first while it is over its part", () => {
    const evicted: string[] = [];
    const memory = createRealtimeMemory(total, (key) => evicted.push(key));
    memory.admitLive("a", "a1", 400);
    memory.keepResult("a1", 400);
    memory.admitLive("a", "a2", 400);
    memory.keepResult("a2", 400);
    expect(memory.admitLive("a", "a3", 400)).toBe(true);
    expect(evicted).toEqual(["a1"]);
  });

  it("when the share is full, drops the oldest kept text of the Organization that holds the most", () => {
    const evicted: string[] = [];
    const memory = createRealtimeMemory(total * 8, (key) => evicted.push(key));
    memory.admitLive("a", "a1", 8_000);
    memory.keepResult("a1", 8_000);
    for (const organization of ["b", "c", "d", "e", "f", "g", "h"]) {
      memory.admitLive(organization, `${organization}1`, 7_000);
    }
    memory.admitLive("b", "b2", 500);
    memory.keepResult("b2", 500);
    expect(memory.admitLive("i", "i1", 7_000)).toBe(true);
    expect(evicted).toEqual(["a1"]);
    expect(memory.admitLive("j", "j1", 7_600)).toBe(true);
    expect(evicted).toEqual(["a1", "b2"]);
    expect(memory.admitLive("k", "k1", 1_000)).toBe(false);
  });
});

describe("realtime memory, when the largest holder only has live dictations", () => {
  it("drops the oldest kept text of the largest Organization that keeps one", () => {
    const evicted: string[] = [];
    const memory = createRealtimeMemory(total * 8, (key) => evicted.push(key));
    memory.admitLive("a", "a1", 7_900);
    for (const organization of ["b", "c", "d", "e", "f", "g", "h"]) {
      memory.admitLive(organization, `${organization}1`, 7_000);
    }
    memory.admitLive("z", "z1", 1_000);
    memory.keepResult("z1", 1_000);
    expect(memory.admitLive("y", "y1", 7_000)).toBe(true);
    expect(evicted).toEqual(["z1"]);
  });

  it("drops no kept text for a start that live dictations alone leave no room for", () => {
    const evicted: string[] = [];
    const memory = createRealtimeMemory(total * 8, (key) => evicted.push(key));
    memory.admitLive("a", "a1", 100);
    memory.keepResult("a1", 100);
    memory.admitLive("a", "a2", 7_050);
    for (const organization of ["b", "c", "d", "e", "f", "g", "h"]) {
      memory.admitLive(organization, `${organization}1`, 7_900);
    }
    expect(memory.admitLive("i", "i1", 1_500)).toBe(true);
    expect(memory.admitLive("a", "a3", 900)).toBe(false);
    expect(evicted).toEqual([]);
  });
});

describe("realtime start limits", () => {
  it("takes a start from the End User's, the Organization's and the provider's buckets, and answers when one is empty", () => {
    let clock = 0;
    const limits = createStartLimits({ endUser: { burst: 2, perSecond: 0.1 }, publicAssistant: { burst: 1, perSecond: 1 }, publicClip: { burst: 1, perSecond: 1 }, organization: { burst: 3, perSecond: 1 }, provider: { burst: 100, perSecond: 10 } }, () => clock);
    expect(limits.take("o", "u1")).toBeUndefined();
    expect(limits.take("o", "u1")).toBeUndefined();
    expect(limits.take("o", "u1")).toBe(10);
    expect(limits.take("o", "u2")).toBeUndefined();
    expect(limits.take("o", "u3")).toBe(1);
    clock = 1_000;
    expect(limits.take("o", "u3")).toBeUndefined();
  });

  it("gives each Assistant without a backend a bucket of its own, apart from the shared ones, of 12 starts and one more every 5 seconds by default", () => {
    let clock = 0;
    const limits = createStartLimits(defaultStartRates, () => clock);
    for (let count = 0; count < 12; count += 1) {
      expect(limits.takePublic("o", "a1")).toBeUndefined();
    }
    expect(limits.takePublic("o", "a1")).toBe(5);
    expect(limits.takePublic("o", "a2")).toBeUndefined();
    expect(limits.takePublic("p", "a1")).toBeUndefined();
    expect(limits.take("o", "u1")).toBeUndefined();
    clock = 5_000;
    expect(limits.takePublic("o", "a1")).toBeUndefined();
    expect(limits.takePublic("o", "a1")).toBe(5);
  });

  it("gives the clips of each Assistant without a backend a bucket apart from its starts, of 30 clips and one more every second by default", () => {
    let clock = 0;
    const limits = createStartLimits(defaultStartRates, () => clock);
    for (let count = 0; count < 12; count += 1) {
      expect(limits.takePublic("o", "a1")).toBeUndefined();
    }
    for (let count = 0; count < 30; count += 1) {
      expect(limits.takePublicClip("o", "a1")).toBeUndefined();
    }
    expect(limits.takePublicClip("o", "a1")).toBe(1);
    expect(limits.takePublicClip("o", "a2")).toBeUndefined();
    expect(limits.takePublic("o", "a2")).toBeUndefined();
    clock = 1_000;
    expect(limits.takePublicClip("o", "a1")).toBeUndefined();
    expect(limits.takePublicClip("o", "a1")).toBe(1);
  });
});
