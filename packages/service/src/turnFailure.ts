import type { TurnFailureReason } from "@usewisp/embed-protocol/turn";
import type { Outcome } from "./log.js";
import type { LimitHit } from "./turnLimits.js";

export class TurnFailure extends Error {
  constructor(
    readonly reason: TurnFailureReason,
    readonly outcome: Outcome,
    readonly limit?: LimitHit,
  ) {
    super(outcome);
  }
}
