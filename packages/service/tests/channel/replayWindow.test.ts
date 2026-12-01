import { readFileSync } from "node:fs";
import { replayWindowSize } from "@usewisp/embed-protocol/channelConstants";
import { describe, expect, it } from "vitest";
import { createReplayWindow } from "../../src/replayWindow.js";
import type { WindowDecision } from "../../src/replayWindow.js";

interface WindowVectors {
  rejected: { window: { size: number; sequence: { counter: number; result: string }[] } };
}

const vectors = JSON.parse(readFileSync(new URL("../../../../docs/spec/encrypted-channel-vectors.json", import.meta.url), "utf8")) as WindowVectors;

const specResults: Record<WindowDecision, string> = { ok: "accept", tooOld: "counter_too_old", replayed: "counter_replayed" };

describe("the replay window", () => {
  it("decides the vector sequence exactly", () => {
    const window = createReplayWindow();
    expect(vectors.rejected.window.size).toBe(replayWindowSize);
    const decisions = vectors.rejected.window.sequence.map(({ counter }) => specResults[window.checkAndRecord(counter)]);
    expect(decisions).toEqual(vectors.rejected.window.sequence.map(({ result }) => result));
  });

  it("checks without recording", () => {
    const window = createReplayWindow();
    expect(window.check(7)).toBe("ok");
    expect(window.check(7)).toBe("ok");
    expect(window.checkAndRecord(7)).toBe("ok");
    expect(window.check(7)).toBe("replayed");
  });

  it("accepts every counter above the highest on a fresh channel, including the largest", () => {
    const window = createReplayWindow();
    expect(window.checkAndRecord(2 ** 32 - 1)).toBe("ok");
    expect(window.checkAndRecord(2 ** 32 - 1 - replayWindowSize)).toBe("ok");
    expect(window.check(2 ** 32 - 2 - replayWindowSize)).toBe("tooOld");
  });

  it("keeps counters accepted below the highest after it moves within the window", () => {
    const window = createReplayWindow();
    for (const counter of [10, 4, 12, 1030]) {
      expect(window.checkAndRecord(counter)).toBe("ok");
    }
    expect(window.check(12)).toBe("replayed");
    expect(window.check(10)).toBe("replayed");
    expect(window.check(4)).toBe("tooOld");
    expect(window.check(11)).toBe("ok");
    expect(window.check(6)).toBe("ok");
  });

  it("forgets everything below a jump larger than the window", () => {
    const window = createReplayWindow();
    for (const counter of [0, 1, 2]) {
      window.checkAndRecord(counter);
    }
    expect(window.checkAndRecord(5000)).toBe("ok");
    expect(window.check(2)).toBe("tooOld");
    expect(window.check(5000 - replayWindowSize)).toBe("ok");
    expect(window.checkAndRecord(5000 - 1)).toBe("ok");
    expect(window.check(5000 - 1)).toBe("replayed");
  });

  it("marks the previous highest when the window moves by exactly its size", () => {
    const window = createReplayWindow();
    window.checkAndRecord(100);
    window.checkAndRecord(100 + replayWindowSize);
    expect(window.check(100)).toBe("replayed");
    expect(window.check(99)).toBe("tooOld");
  });
});
