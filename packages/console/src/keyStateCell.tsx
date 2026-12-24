import { keyState } from "./apiKeyMessages.js";
import { CopyID } from "./copyID.js";
import { formatDateTime } from "./formatting.js";
import type { APIKey } from "./managementAPI.js";

export function KeyStateCell({ apiKey }: { apiKey: APIKey }) {
  return (
    <td className="key-state">
      <span className="state-pill" data-state={apiKey.state}>
        {keyState(apiKey)}
      </span>
      {apiKey.state === "pending" && apiKey.pendingUntil && (
        <small>Expires {formatDateTime(apiKey.pendingUntil)}</small>
      )}
    </td>
  );
}

export function KeyNameCell({ apiKey }: { apiKey: APIKey }) {
  return (
    <td>
      <span className="key-name" title={apiKey.name}>
        {apiKey.name}
      </span>
      <CopyID value={apiKey.keyID} />
    </td>
  );
}
