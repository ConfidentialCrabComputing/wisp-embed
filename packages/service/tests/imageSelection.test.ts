import { describe, expect, it } from "vitest";
import type { StoredEntry } from "../src/conversations.js";
import { imageWeight } from "../src/contextWindow.js";
import { dataURLBytes } from "../src/imageCheck.js";
import { shownImageMessages } from "../src/imageSelection.js";

let sequence = 0;

function stored(turnID: string, content: StoredEntry["content"]): StoredEntry {
  sequence += 1;
  return { sequence, turnID, createdAt: "2026-11-19T10:00:00.000Z", content };
}

function exchange(turnID: string, byteLengths: number[]): StoredEntry[] {
  const images = byteLengths.map((byteLength) => ({ mediaType: "image/png" as const, byteLength, width: 10, height: 10 }));
  return [stored(turnID, { kind: "endUserMessage", text: turnID, images }), stored(turnID, { kind: "assistantMessage", text: "ok" })];
}

function turnsOf(entries: StoredEntry[]): string[] {
  return entries.map((entry) => entry.turnID);
}

describe("which messages' images the model is shown", () => {
  it("are those of the latest five replayed messages with images, newest first, never a failed message's or one without images", () => {
    const entries = [
      ...["t1", "t2", "t3", "t4", "t5", "t6"].flatMap((turnID) => exchange(turnID, [100])),
      stored("t7", { kind: "endUserMessage", text: "no image" }),
      stored("t7", { kind: "assistantMessage", text: "ok" }),
      stored("t8", { kind: "endUserMessage", text: "failed", images: [{ mediaType: "image/png", byteLength: 100, width: 10, height: 10 }] }),
      stored("t8", { kind: "turnFailed", reason: "modelFailed" }),
      stored("t9", { kind: "endUserMessage", text: "current", images: [{ mediaType: "image/jpeg", byteLength: 100, width: 10, height: 10 }] }),
    ];
    expect(turnsOf(shownImageMessages(entries, "t9"))).toEqual(["t9", "t6", "t5", "t4", "t3"]);
    expect(turnsOf(shownImageMessages(entries.slice(0, 4), "t9"))).toEqual(["t2", "t1"]);
  });

  it("stop at the first older message whose images would take the data past 16 MB", () => {
    const entries = [...exchange("t1", [100]), ...exchange("t2", [200_000]), ...exchange("t3", [1_000, 1_000]), ...exchange("t4", [2_900_000]), ...exchange("t5", [9_000_000])];
    expect(turnsOf(shownImageMessages(entries, "t6"))).toEqual(["t5", "t4", "t3"]);
    expect(dataURLBytes({ mediaType: "image/png", byteLength: 9_000_000 }) + dataURLBytes({ mediaType: "image/png", byteLength: 2_900_000 })).toBeLessThan(16_000_000);
  });

  it("always include the message that opens the current Turn, and no earlier message past the budget, even the newest", () => {
    const oversized = [...exchange("t1", [100]), ...exchange("t2", [20_000_000])];
    const current = stored("t3", { kind: "endUserMessage", text: "current", images: [{ mediaType: "image/png", byteLength: 20_000_000, width: 10, height: 10 }] });
    expect(turnsOf(shownImageMessages([...oversized, current], "t3"))).toEqual(["t3"]);
    expect(turnsOf(shownImageMessages([...oversized, stored("t4", { kind: "endUserMessage", text: "text only" })], "t4"))).toEqual([]);
  });

  it("keep the images of the message a results Turn still answers, even past the budget", () => {
    const message = stored("t2", { kind: "endUserMessage", text: "big", images: [{ mediaType: "image/png", byteLength: 13_000_000, width: 10, height: 10 }] });
    const round = stored("t2", { kind: "toolCalls", text: "", calls: [{ callID: "a", name: "getBalance", arguments: {} }] });
    const results = stored("t3", { kind: "toolResults", results: [{ callID: "a", outcome: { status: "ok", result: 1 } }] });
    expect(turnsOf(shownImageMessages([...exchange("t1", [13_000_000]), message, round, results], "t3"))).toEqual(["t2"]);
  });

  it("weigh an image by its pixels, one token per 32 by 32, at most 16,384 tokens", () => {
    expect([imageWeight(900, 1100), imageWeight(32, 32), imageWeight(33, 1), imageWeight(8000, 8000)]).toEqual([3 * 29 * 35, 3, 6, 3 * 16_384]);
  });
});
