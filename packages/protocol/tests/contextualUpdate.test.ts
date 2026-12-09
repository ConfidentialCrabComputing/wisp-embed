import { describe, expect, it } from "vitest";
import { contextualUpdatesPath, contextualUpdatesRequestSchema, fitsContextualUpdate, maxContextualUpdatesJSONBytes } from "../src/contextualUpdate.js";
import { turnEventSchema, turnRequestSchema } from "../src/turn.js";

const messageID = "00000000-0000-4000-8000-000000000001";

describe("Contextual Updates", () => {
  it("are at most 4 KB of UTF-8 each, counted in bytes, not characters", () => {
    expect([fitsContextualUpdate("a".repeat(4_096)), fitsContextualUpdate("a".repeat(4_097))]).toEqual([true, false]);
    expect([fitsContextualUpdate("é".repeat(2_048)), fitsContextualUpdate("é".repeat(2_049)), fitsContextualUpdate("😀".repeat(1_025))]).toEqual([true, false, false]);
  });

  it("travel as 1 to 10 non-empty texts, alone or beside either kind of Turn", () => {
    expect(contextualUpdatesRequestSchema.safeParse({ contextualUpdates: ["On the invoices page"] }).success).toBe(true);
    for (const contextualUpdates of [[], [""], Array.from({ length: 11 }, () => "x"), ["a".repeat(4_097)]]) {
      expect(contextualUpdatesRequestSchema.safeParse({ contextualUpdates }).success).toBe(false);
      expect(turnRequestSchema.safeParse({ messageID, message: { text: "Hi" }, contextualUpdates }).success).toBe(false);
    }
    expect(turnRequestSchema.safeParse({ messageID, message: { text: "Hi" }, contextualUpdates: ["x"] }).success).toBe(true);
    const results = { turnID: "00000000-0000-4000-8000-000000000000", results: [{ callID: "a", outcome: { status: "ok", result: 1 } }] };
    expect(turnRequestSchema.safeParse({ messageID, toolResults: results, contextualUpdates: ["x"] }).success).toBe(true);
    expect(turnRequestSchema.safeParse({ messageID, contextualUpdates: ["x"] }).success).toBe(false);
  });

  it("say whether a Turn creates its Conversation with an optional boolean, absent meaning it does not", () => {
    const message = { message: { text: "Hi" } };
    expect([true, false, undefined].map((createsConversation) => turnRequestSchema.safeParse({ messageID, ...message, createsConversation }).data?.createsConversation)).toEqual([true, false, undefined]);
    for (const createsConversation of ["true", 1, null, {}]) {
      expect(turnRequestSchema.safeParse({ messageID, ...message, createsConversation }).success).toBe(false);
    }
  });

  it("fit the request body bound even when every character is escaped", () => {
    const worst = JSON.stringify({ contextualUpdates: Array.from({ length: 10 }, () => "\u0001".repeat(4_096)) });
    expect(new TextEncoder().encode(worst).byteLength).toBeLessThanOrEqual(maxContextualUpdatesJSONBytes);
    expect(contextualUpdatesPath("a b", "c")).toBe("/v1/assistants/a%20b/conversations/c/contextual-updates");
  });
});

describe("a Turn too long for the model's context", () => {
  it("fails with its own reason", () => {
    expect(turnEventSchema.safeParse({ seq: 3, kind: "turn.failed", failure: { reason: "contextTooLong" } }).success).toBe(true);
  });
});

describe("a Turn refused by a limit", () => {
  it("is one event naming the limit's scope and when to retry", () => {
    const event = { seq: 1, kind: "turn.limit", scope: "organizationMonth", retryAt: "2026-12-01T00:00:00.000Z" };
    expect(turnEventSchema.safeParse(event).success).toBe(true);
    expect(turnEventSchema.parse({ ...event, scope: "weekly" })).toMatchObject({ scope: "endUserDay" });
    expect(turnEventSchema.safeParse({ ...event, retryAt: "tomorrow" }).success).toBe(false);
  });
});
