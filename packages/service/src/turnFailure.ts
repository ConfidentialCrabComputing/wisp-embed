import type { TurnFailureReason } from "@usewisp/embed-protocol/turn";
import type { Outcome } from "./log.js";

export class TurnFailure extends Error {
  constructor(
    readonly reason: TurnFailureReason,
    readonly outcome: Outcome,
  ) {
    super(outcome);
  }
}
