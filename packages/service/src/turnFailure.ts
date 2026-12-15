import type { TurnFailureReason } from "@usewisp/embed-protocol/turn";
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
