import { describe, expect, it } from "vitest";
import { maxCallsPerRound, maxMessageBytes, turnEventSchema, turnPath, turnRequestSchema } from "../src/turn.js";

describe("turn request", () => {
  it("accepts one non-empty message of at most 16 KB, counted in bytes", () => {
    expect(turnRequestSchema.safeParse({ message: { text: "a".repeat(maxMessageBytes) } }).success).toBe(true);
    expect(turnRequestSchema.safeParse({ message: { text: "é".repeat(maxMessageBytes / 2 + 1) } }).success).toBe(false);
    expect(turnRequestSchema.safeParse({ message: { text: "" } }).success).toBe(false);
    expect(turnRequestSchema.safeParse({ message: { text: "hi", images: [] } }).success).toBe(false);
  });

  it("carries either a message or the results of one round, 1 to 16 of them", () => {
    const turnID = "7d6c5b4a-3928-4170-8a6b-5c4d3e2f1a0b";
    const result = (callID: string) => ({ callID, outcome: { status: "ok", result: { label: callID } } });
    const round = (count: number) => ({ toolResults: { turnID, results: Array.from({ length: count }, (_unused, index) => result(`c${index}`)) } });
    expect(turnRequestSchema.safeParse(round(1)).success).toBe(true);
    expect(turnRequestSchema.safeParse(round(maxCallsPerRound)).success).toBe(true);
    expect(turnRequestSchema.safeParse(round(maxCallsPerRound + 1)).success).toBe(false);
    expect(turnRequestSchema.safeParse(round(0)).success).toBe(false);
    expect(turnRequestSchema.safeParse({ ...round(1), message: { text: "hi" } }).error?.issues.map((issue) => issue.message)).toEqual(["A Turn carries either a message or tool results"]);
    expect(turnRequestSchema.safeParse({}).success).toBe(false);
    expect(turnRequestSchema.safeParse({ toolResults: { turnID, results: [{ ...result("c"), callID: "x".repeat(257) }] } }).success).toBe(false);
    expect(turnRequestSchema.safeParse({ toolResults: { turnID, results: [{ callID: "c", outcome: { status: "cancelled" } }] } }).success).toBe(false);
    expect(turnRequestSchema.safeParse({ toolResults: { turnID: "t", results: [result("c")] } }).success).toBe(false);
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

  it("parses a tool call, with its problem when it must not run, and the end of a round", () => {
    const call = { seq: 2, kind: "tool.call", callID: "c", name: "getBalance", arguments: { currency: "EUR" } };
    expect(turnEventSchema.parse(call)).toEqual(call);
    expect(turnEventSchema.parse({ ...call, arguments: {}, problem: "unknownTool" })).toMatchObject({ problem: "unknownTool" });
    expect(turnEventSchema.safeParse({ ...call, problem: "other" }).success).toBe(false);
    expect(turnEventSchema.parse({ ...call, problem: "invalidArguments", violations: ["/currency must be string"] })).toMatchObject({ violations: ["/currency must be string"] });
    expect(turnEventSchema.safeParse({ ...call, problem: "invalidArguments", violations: Array.from({ length: 11 }, () => "x") }).success).toBe(false);
    expect(turnEventSchema.safeParse({ ...call, problem: "invalidArguments", violations: ["x".repeat(300)] }).success).toBe(true);
    expect(turnEventSchema.safeParse({ ...call, problem: "invalidArguments", violations: ["x".repeat(301)] }).success).toBe(false);
    expect(turnEventSchema.safeParse({ ...call, arguments: ["EUR"] }).success).toBe(false);
    expect(turnEventSchema.safeParse({ ...call, callID: "" }).success).toBe(false);
    expect(turnEventSchema.parse({ seq: 3, kind: "turn.toolResultsRequired" })).toEqual({ seq: 3, kind: "turn.toolResultsRequired" });
    expect(turnEventSchema.parse({ ...call, timeoutSeconds: 120 })).toMatchObject({ timeoutSeconds: 120 });
    expect(turnEventSchema.safeParse({ ...call, timeoutSeconds: 121 }).success).toBe(false);
  });

  it("keeps the Assistant id a single path segment", () => {
    expect(turnPath("a/b c", "d/e")).toBe("/v1/assistants/a%2Fb%20c/conversations/d%2Fe/turns");
  });
});
