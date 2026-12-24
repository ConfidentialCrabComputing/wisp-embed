import type { SignedOutcome } from "./signedRequests.js";

export const recoveryKeyLocked =
  "A recovery key is already set. Only it can replace it: use Replace the enrollment key with the recovery key file, and set a new recovery key there.";

const messages: Record<string, string> = {
  unauthenticated:
    "The service did not accept this key for this Organization. Check the Organization ID and the key file.",
  requestReplayed: "The service saw this request already. Try again.",
  enrollmentKeyInUse:
    "This enrollment key already belongs to an Organization. Generate new keys.",
  tooManyOrganizationRequests:
    "Too many Organization requests were sent. Try again later.",
  clerkOrganizationNotLinked:
    "No Clerk Organization is linked to this Organization yet. Link the Console first.",
  clerkOrganizationAlreadyLinked:
    "This Clerk Organization is already linked to another Organization.",
  memberNotFound: "This user is not a Member of the linked Clerk Organization.",
  apiKeyNotFound:
    "This key request does not exist anymore. It expired, was cancelled, or was already decided.",
  pendingKeyChanged:
    "The key request changed. Close this and open it again before you decide.",
  recoveryKeyLocked,
  organizationPendingApproval: "Wisp has not approved this Organization yet.",
  passkeyNotUsed:
    "The browser did not give a passkey. Try again, or sign with the key file.",
  passkeyInvalid: "The browser did not make a valid passkey. Try again.",
  tooManyPasskeys: "This Organization has 10 passkeys. Remove one first.",
  passkeyInUse: "This passkey is already registered.",
  passkeyNotFound: "This passkey is not registered anymore.",
  tooManyBackOfficeKeys:
    "This Organization has 20 connected back offices, the most it can have. Revoke one in API keys first.",
  passkeysDisabled: "This service does not accept passkeys.",
  attestationFailed:
    "The service could not prove it runs the expected code. Nothing was sent.",
};

export const lostApprovedSecret =
  "The service approved this key, but its answer was lost, and the secret with it. Revoke the key in the list, then request a new key.";

export const approvalStillPending =
  "We could not confirm the approval. The key still waits for approval: check it, then approve it again.";

export const approvalUnchecked =
  "We could not confirm the approval, and could not check the key. Close this, reload the list, and check the key before you decide again.";

export const uncertainResult =
  "We could not confirm the result. Check the state, then try again.";

export function signedFailureMessage(outcome: SignedOutcome<unknown>): string {
  if (outcome.kind === "refused") {
    return (
      messages[outcome.error] ??
      `The service refused the request (${outcome.error}).`
    );
  }
  return uncertainResult;
}
