import { assistantName } from "./assistantLookup.js";
import type { AssistantLookup } from "./assistantLookup.js";
import { formatDateTime } from "./formatting.js";
import type { APIKey, Outcome } from "./managementAPI.js";
import { refusalMessage } from "./workspaceMessages.js";

export const lastFullAccessKey =
  "This is the last active key that reaches every Assistant, so the service keeps it. A pending key does not count. First get another key that reaches every Assistant: request one here and have it approved, or create one from your backend. Then you can revoke this key.";

export function removalFailure(key: APIKey, outcome: Outcome<void>): string {
  if (outcome.kind === "refused" && outcome.error === "lastFullAccessKey") {
    return lastFullAccessKey;
  }
  if (outcome.kind === "refused") {
    return refusalMessage(outcome);
  }
  if (key.state === "pending") {
    return "The service did not cancel the request.";
  }
  return "The service did not revoke the key.";
}

export function removed(key: APIKey): string {
  if (key.state === "pending") {
    return `Cancelled the request for ${key.name}.`;
  }
  return `Revoked ${key.name}.`;
}

function uncertainCancel(key: APIKey, listed: Outcome<APIKey[]>): string {
  if (listed.kind !== "ok") {
    return `We could not confirm whether the request for ${key.name} was cancelled, and the list could not be reloaded. Select Reload list to check.`;
  }
  if (listed.value.some((entry) => entry.keyID === key.keyID)) {
    return `We could not confirm the cancellation of the request for ${key.name}. The request is still in the list: cancel it again if you want to remove it.`;
  }
  return removed(key);
}

export function afterUncertainRemoval(
  key: APIKey,
  listed: Outcome<APIKey[]>,
): string {
  if (key.state === "pending") {
    return uncertainCancel(key, listed);
  }
  if (listed.kind !== "ok") {
    return `We could not confirm whether ${key.name} was revoked, and the list could not be reloaded. Select Reload list to check.`;
  }
  if (listed.value.some((entry) => entry.keyID === key.keyID)) {
    return `We could not confirm the revocation of ${key.name}. The key is still in the list: revoke it again if you want to remove it.`;
  }
  return removed(key);
}

export function keyState(key: APIKey): string {
  if (key.state === "active") {
    return "Active";
  }
  if (!key.pendingUntil) {
    return "Pending approval";
  }
  return `Pending approval, expires ${formatDateTime(key.pendingUntil)}`;
}

export function keyReach(lookup: AssistantLookup, key: APIKey): string {
  if (key.assistantIDs === null) {
    return "All Assistants";
  }
  return key.assistantIDs
    .map((assistantID) => assistantName(lookup, assistantID))
    .join(", ");
}
