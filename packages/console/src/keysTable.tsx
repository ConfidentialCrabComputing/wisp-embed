import type { ReactNode } from "react";
import { formatDateTime } from "./formatting.js";
import { KeyNameCell, KeyStateCell } from "./keyStateCell.js";
import type { APIKey } from "./managementAPI.js";

export function KeysTable({
  keys,
  reach,
  creator,
  actions,
}: {
  keys: APIKey[];
  reach: (key: APIKey) => string;
  creator: (key: APIKey) => string;
  actions: (key: APIKey) => ReactNode;
}) {
  return (
    <div className="table-wrap keys-table">
      <table aria-label="API keys">
        <thead>
          <tr>
            <th>Name</th>
            <th>Reach</th>
            <th>State</th>
            <th>Created by</th>
            <th>Created</th>
            <th>Last used</th>
            <th>
              <span className="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {keys.map((key) => (
            <tr key={key.keyID}>
              <KeyNameCell apiKey={key} />
              <td>{reach(key)}</td>
              <KeyStateCell apiKey={key} />
              <td className="key-creator">{creator(key)}</td>
              <td>{formatDateTime(key.createdAt)}</td>
              <td>
                {(key.lastUsedAt && formatDateTime(key.lastUsedAt)) || "Never"}
              </td>
              <td>{actions(key)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
