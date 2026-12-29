import { describe, expect, it } from "vitest";
import { conversationPath, conversationRecordSchema, conversationsPath, entrySchema } from "../src/conversation.js";
import { turnEventSchema } from "../src/turn.js";

describe("conversation contract", () => {
  it("builds encoded Conversation paths", () => {
    expect(conversationsPath("a b")).toBe("/v1/assistants/a%20b/conversations");
    expect(conversationPath("a", "c/d")).toBe("/v1/assistants/a/conversations/c%2Fd");
  });

  it("reads entries of each kind and refuses unknown failure reasons", () => {
    const base = { sequence: 1, turnID: "t", createdAt: "2026-11-17T12:00:00.000Z" };
    expect(entrySchema.parse({ ...base, kind: "endUserMessage", text: "Hi" })).toEqual({ ...base, kind: "endUserMessage", text: "Hi" });
    expect(entrySchema.parse({ ...base, kind: "turnFailed", reason: "turnExpired" }).kind).toBe("turnFailed");
    expect(entrySchema.parse({ ...base, kind: "turnFailed", reason: "other" })).toMatchObject({ reason: "modelFailed" });
    expect(conversationRecordSchema.safeParse({ conversationID: "c", title: null, createdAt: "x", lastMessageAt: null, runningMessageID: null, entries: [] }).success).toBe(true);
  });

  it("reads the detail of a failed Turn, and an old entry or an unknown detail as the reason alone", () => {
    const base = { sequence: 1, turnID: "t", createdAt: "2026-11-17T12:00:00.000Z", kind: "turnFailed", reason: "modelFailed" };
    expect(entrySchema.parse({ ...base, detail: "stalled", partialText: "Half" })).toEqual({ ...base, detail: "stalled", partialText: "Half" });
    expect(entrySchema.parse({ ...base, detail: "brandNew" })).toEqual(base);
    expect(entrySchema.parse(base)).toEqual(base);
    const record = (entries: object[]) => conversationRecordSchema.parse({ conversationID: "c", title: null, createdAt: "x", lastMessageAt: null, runningMessageID: null, entries }).entries;
    expect(record([{ ...base, reason: "modelUnavailable", detail: "stalled" }, { ...base, reason: "brandNew", detail: "stalled" }, { ...base, detail: "stalled" }])).toStrictEqual([{ ...base, reason: "modelUnavailable" }, base, { ...base, detail: "stalled" }]);
  });

  it("skips entries of a kind it does not know, and still refuses a malformed known one", () => {
    const base = { sequence: 1, turnID: "t", createdAt: "2026-11-17T12:00:00.000Z" };
    const record = { conversationID: "c", title: null, createdAt: "x", lastMessageAt: null, runningMessageID: null };
    const endUserMessage = { ...base, kind: "endUserMessage", text: "Hi" };
    const assistantMessage = { ...base, sequence: 3, kind: "assistantMessage", text: "Hello" };
    const entries = [endUserMessage, { ...base, sequence: 2, kind: "brandNew", x: 1 }, assistantMessage];
    expect(conversationRecordSchema.parse({ ...record, entries }).entries).toHaveLength(2);
    expect(conversationRecordSchema.safeParse({ ...record, entries: [endUserMessage, { ...base, kind: "assistantMessage" }] }).success).toBe(false);
  });

  it("reads a round of tool calls with its outstanding mark, and the results that answer it", () => {
    const base = { sequence: 2, turnID: "t", createdAt: "2026-11-17T12:00:00.000Z" };
    const calls = [{ callID: "c", name: "getBalance", arguments: { currency: "EUR" } }];
    expect(entrySchema.parse({ ...base, kind: "toolCalls", text: "", calls, outstanding: true })).toMatchObject({ kind: "toolCalls", outstanding: true });
    expect(entrySchema.safeParse({ ...base, kind: "toolCalls", text: "", calls: [], outstanding: false }).success).toBe(false);
    expect(entrySchema.safeParse({ ...base, kind: "toolCalls", text: "", calls }).success).toBe(false);
    const results = [{ callID: "c", outcome: { status: "error", message: "Declined" } }];
    expect(entrySchema.parse({ ...base, kind: "toolResults", results })).toEqual({ ...base, kind: "toolResults", results });
  });

  it("opens a Turn stream with its id alone", () => {
    expect(turnEventSchema.parse({ seq: 1, kind: "turn.started", turnID: "t", expiresAt: "2026-11-17T12:05:30.000Z" })).toEqual({ seq: 1, kind: "turn.started", turnID: "t" });
  });

  it("carries each entry's message id when the Turn that wrote it had one, partial text on a failure, and the running Turn's message id", () => {
    const messageID = "00000000-0000-4000-8000-000000000001";
    const base = { sequence: 1, turnID: "t", messageID, createdAt: "2026-11-17T12:00:00.000Z" };
    expect(entrySchema.parse({ ...base, kind: "turnFailed", reason: "modelFailed", partialText: "Half an" })).toEqual({ ...base, kind: "turnFailed", reason: "modelFailed", partialText: "Half an" });
    expect(entrySchema.safeParse({ ...base, messageID: "m", kind: "endUserMessage", text: "Hi" }).success).toBe(false);
    expect(entrySchema.safeParse({ ...base, kind: "turnFailed", reason: "modelFailed", partialText: "" }).success).toBe(false);
    const record = { conversationID: "c", title: null, createdAt: "x", lastMessageAt: null, entries: [] };
    expect(conversationRecordSchema.parse({ ...record, runningMessageID: messageID }).runningMessageID).toBe(messageID);
    expect([conversationRecordSchema.safeParse({ ...record, runningMessageID: true }).success, conversationRecordSchema.safeParse(record).success]).toEqual([false, false]);
  });
});
