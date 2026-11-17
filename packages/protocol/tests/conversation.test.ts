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

  it("opens a Turn stream with its id and lease expiry", () => {
    expect(turnEventSchema.parse({ seq: 1, kind: "turn.started", turnID: "t", expiresAt: "2026-11-17T12:05:30.000Z" }).kind).toBe("turn.started");
  });
});
