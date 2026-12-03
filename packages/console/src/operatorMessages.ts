import type { Issue } from "./assistantForm.js";
import { refusalMessage } from "./workspaceMessages.js";

const operatorRefusals: Record<string, string> = {
  unauthenticated:
    "Your sign-in is not accepted as a Wisp Operator. Sign in again, or check that the service names this Clerk Organization as the Operators' one.",
  organizationNotFound: "This Organization no longer exists.",
  organizationAlreadyApproved: "This Organization is already approved.",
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
  | "enrollmentPublicKey";

export type OrganizationErrors = Partial<Record<OrganizationField, string>>;

const fields = new Set<string>([
  "name",
  "monthlyTokenLimit",
  "enrollmentPublicKey",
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

const enrollmentKeyPattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

export function tokenLimitError(text: string): string | undefined {
  if (!/^\d+$/.test(text.trim()) || !Number.isSafeInteger(Number(text))) {
    return "Write a whole number of tokens, 0 or more.";
  }
  return undefined;
}

export function enrollmentKeyError(text: string): string | undefined {
  if (!enrollmentKeyPattern.test(text.trim())) {
    return "Paste the 43-character public key the Organization's backend printed.";
  }
  return undefined;
}
