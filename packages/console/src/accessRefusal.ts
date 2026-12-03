import type { Outcome } from "./managementAPI.js";

export type AccessRefusal =
  | "memberPendingApproval"
  | "organizationPendingApproval"
  | "organizationNotLinked";

export function accessRefusal(
  outcome: Outcome<unknown>,
): AccessRefusal | undefined {
  if (outcome.kind !== "refused") {
    return undefined;
  }
  if (
    outcome.status === 403 &&
    (outcome.error === "memberPendingApproval" ||
      outcome.error === "organizationPendingApproval")
  ) {
    return outcome.error;
  }
  if (outcome.status === 403 && outcome.error === "clerkOrganizationNotLinked") {
    return "organizationNotLinked";
  }
  return undefined;
}
