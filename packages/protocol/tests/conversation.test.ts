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
    expect(entrySchema.safeParse({ ...base, kind: "turnFailed", reason: "other" }).success).toBe(false);
    expect(conversationRecordSchema.safeParse({ conversationID: "c", title: null, createdAt: "x", lastMessageAt: null, openTurn: null, entries: [] }).success).toBe(true);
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

  it("opens a Turn stream with its id and lease expiry", () => {
    expect(turnEventSchema.parse({ seq: 1, kind: "turn.started", turnID: "t", expiresAt: "2026-11-17T12:05:30.000Z" }).kind).toBe("turn.started");
  });
});
