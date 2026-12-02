import { keyState } from "./apiKeyMessages.js";
import { formatDateTime } from "./formatting.js";
import type { APIKey } from "./managementAPI.js";

export function KeyStateCell({ apiKey }: { apiKey: APIKey }) {
  return (
    <td className="key-state">
      <span>{keyState(apiKey)}</span>
      {apiKey.state === "pending" && apiKey.pendingUntil && (
        <small>Expires {formatDateTime(apiKey.pendingUntil)}</small>
      )}
    </td>
  );
}
