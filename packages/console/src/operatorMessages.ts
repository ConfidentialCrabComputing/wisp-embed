import type { Issue } from "./assistantForm.js";
import { refusalMessage } from "./workspaceMessages.js";

const operatorRefusals: Record<string, string> = {
  unauthenticated:
    "Your sign-in is not accepted as a Wisp Operator. Sign in again, or check that the service names this Clerk Organization as the Operators' one.",
  clerkOrganizationAlreadyLinked:
    "This Clerk Organization is already linked to another Organization.",
  operatorOrganization:
    "This is the Operators' Clerk Organization. It cannot be linked to an Organization.",
  memberAuthDisabled:
    "The service has no Console sign-in, so it cannot link a Clerk Organization.",
  organizationNotFound: "This Organization no longer exists.",
};

export function operatorRefusal(outcome: {
  status: number;
  error: string;
}): string {
  return operatorRefusals[outcome.error] ?? refusalMessage(outcome);
}

export type OrganizationField =
  | "name"
  | "monthlyTokenLimit"
  | "enrollmentPublicKey"
  | "clerkOrganizationID";

export type OrganizationErrors = Partial<Record<OrganizationField, string>>;

const fields = new Set<string>([
  "name",
  "monthlyTokenLimit",
  "enrollmentPublicKey",
  "clerkOrganizationID",
]);

export function fieldErrors(issues: Issue[]): OrganizationErrors {
  const errors: OrganizationErrors = {};
  for (const issue of issues) {
    if (fields.has(issue.path)) {
      errors[issue.path as OrganizationField] = issue.message;
    }
  }
  return errors;
}

const clerkOrganizationPattern = /^org_[A-Za-z0-9]+$/;
const enrollmentKeyPattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

export function tokenLimitError(text: string): string | undefined {
  if (!/^\d+$/.test(text.trim()) || !Number.isSafeInteger(Number(text))) {
    return "Write a whole number of tokens, 0 or more.";
  }
  return undefined;
}

export function clerkOrganizationError(text: string): string | undefined {
  if (!clerkOrganizationPattern.test(text.trim())) {
    return "Write a Clerk Organization ID, like org_2abc.";
  }
  return undefined;
}

export function enrollmentKeyError(text: string): string | undefined {
  if (!enrollmentKeyPattern.test(text.trim())) {
    return "Paste the 43-character public key the Organization's backend printed.";
  }
  return undefined;
}
