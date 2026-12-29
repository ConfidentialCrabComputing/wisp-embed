import { describe, expect, it } from "vitest";
import { maxCallsPerRound, maxMessageBytes, turnCancelResponseSchema, turnEventSchema, turnPath, turnRequestSchema } from "../src/turn.js";

const messageID = "00000000-0000-4000-8000-000000000001";

describe("turn request", () => {
  it("accepts one non-empty message of at most 16 KB, counted in bytes", () => {
    expect(turnRequestSchema.safeParse({ messageID, message: { text: "a".repeat(maxMessageBytes) } }).success).toBe(true);
    expect(turnRequestSchema.safeParse({ messageID, message: { text: "é".repeat(maxMessageBytes / 2 + 1) } }).success).toBe(false);
    expect(turnRequestSchema.safeParse({ messageID, message: { text: "" } }).success).toBe(false);
    expect(turnRequestSchema.safeParse({ messageID, message: { text: "hi", images: [] } }).success).toBe(false);
  });

  it("names its message with a UUID the SDK made, required on every kind of Turn", () => {
    const message = { message: { text: "Hi" } };
    expect(turnRequestSchema.safeParse(message).success).toBe(false);
    expect(turnRequestSchema.safeParse({ ...message, messageID: "not-a-uuid" }).success).toBe(false);
    expect(turnRequestSchema.safeParse({ ...message, messageID }).data?.messageID).toBe(messageID);
  });

  it("carries either a message or the results of one round, 1 to 16 of them", () => {
    const turnID = "7d6c5b4a-3928-4170-8a6b-5c4d3e2f1a0b";
    const result = (callID: string) => ({ callID, outcome: { status: "ok", result: { label: callID } } });
    const round = (count: number) => ({ toolResults: { turnID, results: Array.from({ length: count }, (_unused, index) => result(`c${index}`)) } });
    expect(turnRequestSchema.safeParse({ messageID, ...round(1) }).success).toBe(true);
    expect(turnRequestSchema.safeParse({ messageID, ...round(maxCallsPerRound) }).success).toBe(true);
    expect(turnRequestSchema.safeParse({ messageID, ...round(maxCallsPerRound + 1) }).success).toBe(false);
    expect(turnRequestSchema.safeParse({ messageID, ...round(0) }).success).toBe(false);
    expect(turnRequestSchema.safeParse({ messageID, ...round(1), message: { text: "hi" } }).error?.issues.map((issue) => issue.message)).toEqual(["A Turn carries either a message or tool results"]);
    expect(turnRequestSchema.safeParse({ messageID }).success).toBe(false);
    expect(turnRequestSchema.safeParse({ messageID, toolResults: { turnID, results: [{ ...result("c"), callID: "x".repeat(257) }] } }).success).toBe(false);
    expect(turnRequestSchema.safeParse({ messageID, toolResults: { turnID, results: [{ callID: "c", outcome: { status: "cancelled" } }] } }).success).toBe(false);
    expect(turnRequestSchema.safeParse({ messageID, toolResults: { turnID: "t", results: [result("c")] } }).success).toBe(false);
  });
});

describe("turn events", () => {
  it("parses the three kinds and refuses an unknown failure reason or a zero sequence number", () => {
    expect(turnEventSchema.parse({ seq: 1, kind: "text.delta", text: "a", extra: true })).toEqual({ seq: 1, kind: "text.delta", text: "a" });
    expect(turnEventSchema.parse({ seq: 2, kind: "turn.completed" })).toEqual({ seq: 2, kind: "turn.completed" });
    expect(turnEventSchema.parse({ seq: 3, kind: "turn.failed", failure: { reason: "modelMismatch" } }).kind).toBe("turn.failed");
    expect(turnEventSchema.parse({ seq: 3, kind: "turn.failed", failure: { reason: "other" } })).toMatchObject({ failure: { reason: "modelFailed" } });
    expect(turnEventSchema.safeParse({ seq: 0, kind: "turn.completed" }).success).toBe(false);
  });

  it("parses the timings of a Turn's end, and drops them when they are malformed", () => {
    const timings = { providerID: "tinfoil", waitMs: 120, firstTokenMs: 640, outputTokensPerSecond: 85.5 };
    expect(turnEventSchema.parse({ seq: 2, kind: "turn.completed", timings })).toEqual({ seq: 2, kind: "turn.completed", timings });
    expect(turnEventSchema.parse({ seq: 2, kind: "turn.toolResultsRequired", timings: { providerID: "redpill", waitMs: 0 } })).toEqual({ seq: 2, kind: "turn.toolResultsRequired", timings: { providerID: "redpill", waitMs: 0 } });
    expect(turnEventSchema.parse({ seq: 2, kind: "turn.completed", timings: { ...timings, waitMs: -1 } })).toEqual({ seq: 2, kind: "turn.completed" });
    expect(turnEventSchema.parse({ seq: 2, kind: "turn.completed", timings: "fast" })).toEqual({ seq: 2, kind: "turn.completed" });
  });

  it("parses a tool call, with its problem when it must not run, and the end of a round", () => {
    const call = { seq: 2, kind: "tool.call", callID: "c", name: "getBalance", arguments: { currency: "EUR" } };
    expect(turnEventSchema.parse(call)).toEqual(call);
    expect(turnEventSchema.parse({ ...call, arguments: {}, problem: "unknownTool" })).toMatchObject({ problem: "unknownTool" });
    expect(turnEventSchema.parse({ ...call, problem: "other" })).toMatchObject({ problem: "invalidArguments" });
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

  it("maps values a newer service adds to known ones", () => {
    const call = { seq: 2, kind: "tool.call", callID: "c", name: "getBalance", arguments: {} };
    expect(turnEventSchema.parse({ seq: 3, kind: "turn.failed", failure: { reason: "brandNew" } })).toMatchObject({ failure: { reason: "modelFailed" } });
    expect(turnEventSchema.parse({ seq: 1, kind: "turn.limit", scope: "brandNew", retryAt: "2026-12-01T00:00:00.000Z" })).toMatchObject({ scope: "endUserDay" });
    for (const scope of ["assistantDay", "assistantMonth", "assistantConcurrentTurns"]) {
      expect(turnEventSchema.parse({ seq: 1, kind: "turn.limit", scope, retryAt: "2026-12-01T00:00:00.000Z" })).toMatchObject({ scope });
    }
    expect(turnEventSchema.parse({ ...call, problem: "brandNew" })).toMatchObject({ problem: "invalidArguments" });
    expect(turnEventSchema.parse(call)).not.toHaveProperty("problem");
  });

  it("keeps a known failure detail, and drops an unknown or missing one without failing the event", () => {
    const failed = (failure: object) => turnEventSchema.parse({ seq: 3, kind: "turn.failed", failure });
    expect(failed({ reason: "modelFailed", detail: "outputTokenLimit" })).toEqual({ seq: 3, kind: "turn.failed", failure: { reason: "modelFailed", detail: "outputTokenLimit" } });
    expect(failed({ reason: "modelFailed", detail: "brandNew" })).toEqual({ seq: 3, kind: "turn.failed", failure: { reason: "modelFailed" } });
    expect(failed({ reason: "modelFailed", detail: 7 })).toEqual({ seq: 3, kind: "turn.failed", failure: { reason: "modelFailed" } });
    expect(failed({ reason: "modelFailed" })).toEqual({ seq: 3, kind: "turn.failed", failure: { reason: "modelFailed" } });
  });

  it("drops a detail sent with another reason, a reason a newer service added included", () => {
    const failed = (failure: object) => turnEventSchema.parse({ seq: 3, kind: "turn.failed", failure });
    expect(failed({ reason: "modelUnavailable", detail: "stalled" })).toStrictEqual({ seq: 3, kind: "turn.failed", failure: { reason: "modelUnavailable" } });
    expect(failed({ reason: "brandNew", detail: "stalled" })).toStrictEqual({ seq: 3, kind: "turn.failed", failure: { reason: "modelFailed" } });
  });

  it("keeps the Assistant id a single path segment", () => {
    expect(turnPath("a/b c", "d/e")).toBe("/v1/assistants/a%2Fb%20c/conversations/d%2Fe/turns");
  });
});

describe("turn cancel response", () => {
  it("reads a state it does not know as finished", () => {
    expect([turnCancelResponseSchema.parse({ state: "cancelled" }).state, turnCancelResponseSchema.parse({ state: "later" }).state]).toEqual(["cancelled", "finished"]);
  });
});
