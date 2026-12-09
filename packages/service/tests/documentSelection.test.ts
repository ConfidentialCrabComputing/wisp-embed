import { describe, expect, it } from "vitest";
import type { StoredEntry } from "../src/conversations.js";
import { loadedDocumentMessages } from "../src/documentSelection.js";

let sequence = 0;

function stored(turnID: string, content: StoredEntry["content"]): StoredEntry {
  sequence += 1;
  return { sequence, turnID, createdAt: "2026-12-07T10:00:00.000Z", content };
}

function attached(characters: number[]): { documents: NonNullable<Extract<StoredEntry["content"], { kind: "endUserMessage" }>["documents"]> } {
  return {
    documents: characters.map((count) => ({
      documentID: crypto.randomUUID(),
      name: "notes.txt",
      mediaType: "text/plain" as const,
      byteLength: Math.max(1, count),
      characters: count,
      readable: true,
    })),
  };
}

function message(turnID: string, characters: number[]): StoredEntry {
  return stored(turnID, { kind: "endUserMessage", text: turnID, ...attached(characters) });
}

function turnsOf(entries: StoredEntry[]): string[] {
  return entries.map((entry) => entry.turnID);
}

describe("which messages' documents a Turn loads", () => {
  it("are none of a failed message's, so a plain message after 30 failed ones with documents loads none", () => {
    const failed = Array.from({ length: 30 }, (_, index) => [message(`f${index}`, [400_000, 400_000]), stored(`f${index}`, { kind: "turnFailed", reason: "contextTooLong" })]).flat();
    const current = stored("now", { kind: "endUserMessage", text: "Hello" });
    expect(loadedDocumentMessages([...failed, current], "now", 0)).toEqual([]);
  });

  it("stop at the first older message whose characters would take the documents past 2 MB, newest first", () => {
    const answered = Array.from({ length: 40 }, (_, index) => [message(`a${index}`, [400_000, 400_000, 400_000, 400_000, 400_000]), stored(`a${index}`, { kind: "assistantMessage", text: "ok" })]).flat();
    const current = stored("now", { kind: "endUserMessage", text: "Hello" });
    expect(turnsOf(loadedDocumentMessages([...answered, current], "now", 0))).toEqual(["a39"]);
    const entries = [message("s1", [700_000]), stored("s1", { kind: "assistantMessage", text: "ok" }), message("s2", [700_000]), stored("s2", { kind: "assistantMessage", text: "ok" }), message("s3", [700_000]), stored("s3", { kind: "assistantMessage", text: "ok" }), current];
    expect(turnsOf(loadedDocumentMessages(entries, "now", 0))).toEqual(["s3", "s2"]);
  });

  it("are those of the latest five replayed messages with documents, whatever their characters", () => {
    const answered = Array.from({ length: 8 }, (_, index) => [message(`u${index}`, [0, 0, 0]), stored(`u${index}`, { kind: "assistantMessage", text: "ok" })]).flat();
    const current = stored("now", { kind: "endUserMessage", text: "Hello" });
    expect(turnsOf(loadedDocumentMessages([...answered, current], "now", 0))).toEqual(["u7", "u6", "u5", "u4", "u3"]);
  });

  it("always load the documents of the message the current Turn answers, also during its tool rounds", () => {
    const earlier = [message("t1", [100]), stored("t1", { kind: "assistantMessage", text: "ok" })];
    const current = message("t2", [4_000_000]);
    const round = stored("t2", { kind: "toolCalls", text: "", calls: [{ callID: "a", name: "getBalance", arguments: {} }] });
    const results = stored("t3", { kind: "toolResults", results: [{ callID: "a", outcome: { status: "ok", result: 1 } }] });
    expect(turnsOf(loadedDocumentMessages([...earlier, current], "t2", 0))).toEqual(["t2"]);
    expect(turnsOf(loadedDocumentMessages([...earlier, current, round, results], "t3", 0))).toEqual(["t2"]);
  });

  it("load nothing before the history start", () => {
    const first = message("t1", [100]);
    const entries = [first, stored("t1", { kind: "assistantMessage", text: "ok" }), message("t2", [100])];
    expect(turnsOf(loadedDocumentMessages(entries, "t2", 0))).toEqual(["t2", "t1"]);
    expect(turnsOf(loadedDocumentMessages(entries, "t2", first.sequence + 1))).toEqual(["t2"]);
  });
});
