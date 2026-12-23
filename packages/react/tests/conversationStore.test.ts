import { describe, expect, it } from "vitest";
import { entry, record, storedCall } from "../../sdk/tests/helpers/scripted.js";
import { conversationRecordSchema } from "@usewisp/embed-protocol/conversation";
import { historyMessages } from "../src/conversationStore.js";

const ok = (result: unknown) => ({ status: "ok", result });
const call = (callID: string) => ({ ...storedCall, callID });

describe("messages rebuilt from history", () => {
  it("pairs each results entry with the closest earlier round waiting for results, even when call ids repeat", () => {
    const stored = conversationRecordSchema.parse(record([
      entry(1, "t1", { kind: "endUserMessage", text: "Pay", messageID: "00000000-0000-4000-8000-000000000001" }),
      entry(2, "t1", { kind: "toolCalls", text: "Checking", calls: [call("c1")], outstanding: false }),
      entry(3, "t2", { kind: "toolResults", results: [{ callID: "c1", outcome: ok(1) }] }),
      entry(4, "t2", { kind: "toolCalls", text: "", calls: [call("c1")], outstanding: false }),
      entry(5, "t3", { kind: "toolResults", results: [{ callID: "c1", outcome: ok(2) }] }),
      entry(6, "t3", { kind: "assistantMessage", text: "Done" }),
    ]));
    expect(historyMessages(stored)).toEqual([
      { key: "message:00000000-0000-4000-8000-000000000001", source: "history", role: "user", text: "Pay", images: [], documents: [], turnID: "t1", messageID: "00000000-0000-4000-8000-000000000001", createdAt: "2026-11-18T12:00:00.000Z" },
      expect.objectContaining({ key: "turn:t1:calls", role: "tools", text: "Checking", outstanding: false, calls: [expect.objectContaining({ callID: "c1", outcome: ok(1) })] }),
      expect.objectContaining({ key: "turn:t2:calls", calls: [expect.objectContaining({ callID: "c1", outcome: ok(2) })] }),
      expect.objectContaining({ key: "turn:t3:answer", role: "assistant", text: "Done" }),
    ]);
  });

  it("leaves a round whose results name other calls unanswered, keeps legacy entries keyed by sequence, an outstanding round open, a failure with its partial text and image metadata, and a sent message under the key it was shown with", () => {
    const stored = conversationRecordSchema.parse(record([
      entry(1, "t1", { kind: "endUserMessage", text: "Look", images: [{ mediaType: "image/png", byteLength: 10 }] }),
      entry(2, "t1", { kind: "toolCalls", text: "", calls: [call("c1"), call("c2")], outstanding: false }),
      entry(3, "t2", { kind: "toolResults", results: [{ callID: "c1", outcome: ok(1) }] }),
      entry(4, "t3", { kind: "endUserMessage", text: "Again", messageID: "00000000-0000-4000-8000-000000000002" }),
      entry(5, "t3", { kind: "turnFailed", reason: "modelFailed", detail: "stalled", partialText: "Half", messageID: "00000000-0000-4000-8000-000000000002" }),
      entry(6, "t4", { kind: "toolCalls", text: "", calls: [call("c3")], outstanding: true }),
    ]));
    const messages = historyMessages(stored, new Map([["00000000-0000-4000-8000-000000000002", "local:3"]]));
    expect(messages.map((message) => message.key)).toEqual(["entry:1", "turn:t1:calls", "local:3", "local:3:answer", "turn:t4:calls"]);
    expect(messages.map((message) => message.source)).toEqual(["history", "history", "currentClient", "currentClient", "history"]);
    expect(messages[0]).toMatchObject({ images: [{ mediaType: "image/png", byteLength: 10, sequence: 1, position: 0 }] });
    expect(messages[1]).toMatchObject({ outstanding: false });
    expect(messages[1]?.role === "tools" && messages[1].calls.map((card) => [card.callID, "outcome" in card])).toEqual([
      ["c1", false],
      ["c2", false],
    ]);
    expect(messages[3]).toMatchObject({ role: "assistant", text: "Half", failure: "modelFailed", failureDetail: "stalled" });
    expect(messages[4]).toMatchObject({ outstanding: true });
  });

  it("shows an old failure without a detail, or a detail on another reason, as its reason alone", () => {
    const stored = conversationRecordSchema.parse(record([entry(1, "t1", { kind: "turnFailed", reason: "modelFailed" }), entry(2, "t2", { kind: "turnFailed", reason: "modelUnavailable", detail: "stalled" })]));
    expect(historyMessages(stored)).toStrictEqual([
      { key: "turn:t1:answer", source: "history", role: "assistant", text: "", failure: "modelFailed", turnID: "t1", messageID: undefined, createdAt: "2026-11-18T12:00:00.000Z" },
      { key: "turn:t2:answer", source: "history", role: "assistant", text: "", failure: "modelUnavailable", turnID: "t2", messageID: undefined, createdAt: "2026-11-18T12:00:00.000Z" },
    ]);
  });

  it("gives results to the latest unanswered round, never to an older round left without results", () => {
    const stored = conversationRecordSchema.parse(
      record([
        entry(1, "t1", { kind: "toolCalls", text: "", calls: [call("c1")], outstanding: false }),
        entry(2, "t2", { kind: "endUserMessage", text: "Instead" }),
        entry(3, "t2", { kind: "toolCalls", text: "", calls: [call("c1")], outstanding: false }),
        entry(4, "t3", { kind: "toolResults", results: [{ callID: "c1", outcome: ok(3) }] }),
      ]),
    );
    const [older, , latest] = historyMessages(stored);
    expect([older?.role === "tools" && older.calls[0]?.outcome, latest?.role === "tools" && latest.calls[0]?.outcome]).toEqual([undefined, ok(3)]);
  });

  it("never gives results to an older round past the round just before them, even when their call ids match it", () => {
    const stored = conversationRecordSchema.parse(
      record([
        entry(1, "t1", { kind: "toolCalls", text: "", calls: [call("c1")], outstanding: false }),
        entry(2, "t2", { kind: "toolCalls", text: "", calls: [call("c2")], outstanding: false }),
        entry(3, "t3", { kind: "toolResults", results: [{ callID: "c1", outcome: ok(1) }] }),
        entry(4, "t4", { kind: "toolResults", results: [{ callID: "c2", outcome: ok(2) }] }),
      ]),
    );
    const [first, second] = historyMessages(stored);
    expect([first?.role === "tools" && "outcome" in (first.calls[0] ?? {}), second?.role === "tools" && second.calls[0]?.outcome]).toEqual([false, ok(2)]);
  });
});
