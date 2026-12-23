import { conversationRecordSchema } from "@usewisp/embed-protocol/conversation";
import { describe, expect, it } from "vitest";
import { RequestFailed } from "../src/transport.js";
import { storedOutcome } from "../src/turnOutcomes.js";
import { aborted, cancelledBeforeSending, classifyTurnOutcome, failedOutcome, interrupted, readTurn } from "../src/turnStream.js";
import type { FailedTurnOutcome, TurnEnd } from "../src/turnStream.js";
import { entry, json, record, scripted, sentMessageID, sse, started } from "./helpers/scripted.js";

const storedID = "00000000-0000-4000-8000-0000000000c1";
const refused = (status: number, error: string, extra: Record<string, unknown> = {}) => () => new Response(JSON.stringify({ error, ...extra }), { status, headers: { "content-type": "application/json" } });

function failed(end: TurnEnd): FailedTurnOutcome {
  if (end.status !== "failed") {
    throw new Error(`expected a failed outcome, got ${end.status}`);
  }
  return end;
}

function stream(text: string): ReadableStream<Uint8Array> {
  return new Response(text).body ?? new ReadableStream();
}

async function read(events: Record<string, unknown>[]): Promise<FailedTurnOutcome> {
  return failed((await readTurn(sse(events).body ?? new ReadableStream(), undefined)).outcome);
}

describe("classifyTurnOutcome", () => {
  it("says the page ended an aborted Turn and the End User a Turn cancelled before sending, both on purpose", () => {
    expect([failed(aborted).endedBy, failed(cancelledBeforeSending).endedBy, failed(interrupted).endedBy]).toEqual(["client", "endUser", "service"]);
    expect(classifyTurnOutcome(failed(aborted))).toEqual({ endedBy: "client", intended: true, sendAgainHelps: true });
    expect(classifyTurnOutcome(failed(cancelledBeforeSending))).toEqual({ endedBy: "endUser", intended: true, sendAgainHelps: true });
  });

  it("says the service lost an interrupted Turn, not on purpose, and that sending again can help", () => {
    expect(classifyTurnOutcome(failed(interrupted))).toEqual({ endedBy: "service", intended: false, sendAgainHelps: true });
    const opened = conversationRecordSchema.parse(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: storedID })]));
    expect(classifyTurnOutcome(failed(storedOutcome(opened, storedID)))).toEqual({ endedBy: "service", intended: false, sendAgainHelps: true });
  });

  it("reads the end of a streamed Turn: a broken stream, a malformed one, a cancel this page did not ask for, and the model's failures", async () => {
    expect(classifyTurnOutcome(failed((await readTurn(stream(""), undefined)).outcome))).toEqual({ endedBy: "transport", intended: false, sendAgainHelps: true });
    expect(classifyTurnOutcome(failed((await readTurn(stream("data: nope\n\n"), undefined)).outcome))).toEqual({ endedBy: "service", intended: false, sendAgainHelps: false });
    expect(classifyTurnOutcome(await read([started("t1"), { kind: "turn.failed", failure: { reason: "cancelled" } }]))).toEqual({ endedBy: "service", intended: false, sendAgainHelps: true });
    expect(classifyTurnOutcome(await read([started("t1"), { kind: "turn.failed", failure: { reason: "modelFailed", detail: "stalled" } }]))).toEqual({ endedBy: "service", intended: false, sendAgainHelps: true });
    expect(classifyTurnOutcome(await read([started("t1"), { kind: "turn.failed", failure: { reason: "modelFailed", detail: "answerTooLong" } }])).sendAgainHelps).toBe(false);
    expect(classifyTurnOutcome(await read([started("t1"), { kind: "turn.failed", failure: { reason: "contextTooLong" } }]))).toEqual({ endedBy: "service", intended: false, sendAgainHelps: false });
    expect(classifyTurnOutcome(await read([started("t1"), { kind: "turn.failed", failure: { reason: "conversationDeleted" } }])).sendAgainHelps).toBe(false);
  });

  it("reads a stored failure as the service's", () => {
    const stored = conversationRecordSchema.parse(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: storedID }), entry(2, "t1", { kind: "turnFailed", reason: "modelFailed", detail: "outputTokenLimit", messageID: storedID })]));
    expect(classifyTurnOutcome(failed(storedOutcome(stored, storedID)))).toEqual({ endedBy: "service", intended: false, sendAgainHelps: false });
  });

  it.each([
    ["responseLost", "transport", true],
    ["streamBroken", "transport", true],
    ["requestRejected", "transport", true],
    ["channelFailed", "transport", true],
    ["busy", "transport", true],
    ["tooLarge", "transport", false],
    ["attestationFailed", "transport", false],
    ["unauthenticated", "client", true],
    ["aborted", "client", true],
  ] as const)("says who ended a Turn that failed %s", (reason, endedBy, sendAgain) => {
    expect(classifyTurnOutcome(failed(failedOutcome(new RequestFailed(reason))))).toEqual({ endedBy, intended: reason === "aborted", sendAgainHelps: sendAgain });
  });

  it.each([
    [409, "turnInProgress", true],
    [409, "toolResultsRequired", true],
    [503, "busy", true],
    [429, "attachmentBudgetExhausted", true],
    [500, "storedDataIntegrity", false],
    [403, "publicAccessOff", false],
    [404, "conversationNotFound", false],
    [409, "turnExceedsAssistantBudget", false],
  ] as const)("says the service refused a Turn with %i %s, and whether sending again can help", (httpStatus, code, sendAgain) => {
    expect(classifyTurnOutcome(failed(failedOutcome(new RequestFailed("refused", httpStatus, code))))).toEqual({ endedBy: "service", intended: false, sendAgainHelps: sendAgain });
  });

  it("says the service rejected a Session Token with a 401, and that only an expired one can pass when sent again", () => {
    expect(classifyTurnOutcome(failed(failedOutcome(new RequestFailed("unauthenticated", 401, "tokenExpired"))))).toEqual({ endedBy: "service", intended: false, sendAgainHelps: true });
    expect(classifyTurnOutcome(failed(failedOutcome(new RequestFailed("unauthenticated", 401, "unauthenticated"))))).toEqual({ endedBy: "service", intended: false, sendAgainHelps: false });
  });

  it("keeps the retry time of a refusal", () => {
    const outcome = failed(failedOutcome(new RequestFailed("refused", 429, "attachmentBudgetExhausted", "2026-12-24T00:00:00.000Z")));
    expect(classifyTurnOutcome(outcome)).toEqual({ endedBy: "service", intended: false, sendAgainHelps: true, retryAt: "2026-12-24T00:00:00.000Z" });
  });
});

describe("the outcome of a sent message", () => {
  it("is classified as the service's refusal when the service refuses the Turn", async () => {
    const { conversation } = scripted([refused(409, "turnExceedsAssistantBudget")]);
    expect(classifyTurnOutcome(failed(await conversation.sendMessage("Hi")))).toEqual({ endedBy: "service", intended: false, sendAgainHelps: false });
  });

  it("ends by the page when getSessionToken fails, and by the service when the service answers 401", async () => {
    const local = scripted([], async () => {
      throw new Error("token route down");
    });
    expect(await local.conversation.sendMessage("Hi")).toMatchObject({ status: "failed", reason: "unauthenticated", endedBy: "client" });
    const service = scripted([refused(401, "unauthenticated")]);
    expect(await service.conversation.sendMessage("Hi")).toMatchObject({ status: "failed", reason: "unauthenticated", endedBy: "service", httpStatus: 401 });
  });

  it("is classified as the service's when the service answers that a Turn this page did not stop was cancelled", async () => {
    const { conversation } = scripted([refused(409, "turnCancelled")]);
    expect(classifyTurnOutcome(failed(await conversation.sendMessage("Hi")))).toEqual({ endedBy: "service", intended: false, sendAgainHelps: true });
  });

  it("is classified as the service's when a recovery read shows its stored failure", async () => {
    const dropped = () => {
      throw new TypeError("network");
    };
    const failedTurn = () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: sentMessageID(0) }), entry(2, "t1", { kind: "turnFailed", reason: "knowledgeBaseUnavailable", messageID: sentMessageID(0) })]));
    const { conversation } = scripted([dropped, failedTurn]);
    expect(classifyTurnOutcome(failed(await conversation.sendMessage("Hi")))).toEqual({ endedBy: "service", intended: false, sendAgainHelps: true });
  });
});
