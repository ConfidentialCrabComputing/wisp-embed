import { describe, expect, it } from "vitest";
import { maxMessageBytes, turnEventSchema, turnPath, turnRequestSchema } from "../src/turn.js";

describe("turn request", () => {
  it("accepts one non-empty message of at most 16 KB, counted in bytes", () => {
    expect(turnRequestSchema.safeParse({ message: { text: "a".repeat(maxMessageBytes) } }).success).toBe(true);
    expect(turnRequestSchema.safeParse({ message: { text: "é".repeat(maxMessageBytes / 2 + 1) } }).success).toBe(false);
    expect(turnRequestSchema.safeParse({ message: { text: "" } }).success).toBe(false);
    expect(turnRequestSchema.safeParse({ message: { text: "hi", images: [] } }).success).toBe(false);
  });
});

describe("turn events", () => {
  it("parses the three kinds and refuses an unknown failure reason or a zero sequence number", () => {
    expect(turnEventSchema.parse({ seq: 1, kind: "text.delta", text: "a", extra: true })).toEqual({ seq: 1, kind: "text.delta", text: "a" });
    expect(turnEventSchema.parse({ seq: 2, kind: "turn.completed" })).toEqual({ seq: 2, kind: "turn.completed" });
    expect(turnEventSchema.parse({ seq: 3, kind: "turn.failed", failure: { reason: "modelMismatch" } }).kind).toBe("turn.failed");
    expect(turnEventSchema.safeParse({ seq: 3, kind: "turn.failed", failure: { reason: "other" } }).success).toBe(false);
    expect(turnEventSchema.safeParse({ seq: 0, kind: "turn.completed" }).success).toBe(false);
  });

  it("keeps the Assistant id a single path segment", () => {
    expect(turnPath("a/b c", "d/e")).toBe("/v1/assistants/a%2Fb%20c/conversations/d%2Fe/turns");
  });
});
