import type { ModelFailureDetail, TurnFailureReason } from "@usewisp/embed-protocol/turn";
import type { Outcome } from "./log.js";
import type { BillingRefusal } from "./billingRefusal.js";

export class TurnFailure extends Error {
  constructor(
    readonly reason: TurnFailureReason,
    readonly outcome: Outcome,
    readonly billingRefusal?: BillingRefusal,
  ) {
    super(outcome);
  }
}

const details: Partial<Record<Outcome, ModelFailureDetail>> = {
  stalled: "stalled",
  turnTimedOut: "turnDeadline",
  streamBroken: "streamBroken",
  streamIncomplete: "streamIncomplete",
  metadataInvalid: "responseInvalid",
  streamMalformed: "responseInvalid",
  finishInvalid: "responseInvalid",
  usageMissing: "usageMissing",
  outputTokenLimit: "outputTokenLimit",
  tooManyToolCalls: "tooManyToolCalls",
  toolCallsInvalid: "toolCallsInvalid",
  answerTooLong: "answerTooLong",
};

export function failureDetail(failure: TurnFailure): ModelFailureDetail | undefined {
  if (failure.reason !== "modelFailed") {
    return undefined;
  }
  return details[failure.outcome];
}
