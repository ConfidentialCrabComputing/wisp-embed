import { describe, expect, it } from "vitest";
import { failureDetail, TurnFailure } from "../src/turnFailure.js";

describe("failure details", () => {
  it("name each model failure by an allowlisted detail, and no other failure", () => {
    const detailOf = (reason: ConstructorParameters<typeof TurnFailure>[0], outcome: ConstructorParameters<typeof TurnFailure>[1]) => failureDetail(new TurnFailure(reason, outcome));
    expect(
      (["stalled", "turnTimedOut", "streamBroken", "streamIncomplete", "metadataInvalid", "streamMalformed", "finishInvalid", "usageMissing", "outputTokenLimit", "tooManyToolCalls", "toolCallsInvalid", "answerTooLong"] as const).map((outcome) => detailOf("modelFailed", outcome)),
    ).toEqual(["stalled", "turnDeadline", "streamBroken", "streamIncomplete", "responseInvalid", "responseInvalid", "responseInvalid", "usageMissing", "outputTokenLimit", "tooManyToolCalls", "toolCallsInvalid", "answerTooLong"]);
    expect([detailOf("modelFailed", "internalError"), detailOf("modelUnavailable", "proxyUnreachable"), detailOf("modelMismatch", "modelMismatch"), detailOf("contextTooLong", "contextTooLong")]).toEqual([undefined, undefined, undefined, undefined]);
  });
});
