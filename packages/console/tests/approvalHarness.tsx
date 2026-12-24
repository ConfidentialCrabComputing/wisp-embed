import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, vi } from "vitest";
import { APIKeysScreen } from "../src/apiKeysScreen.js";
import { createManagementAPI } from "../src/managementAPI.js";
import type {
  APIKey,
  Outcome,
  WispOrganization,
} from "../src/managementAPI.js";
import { apiKey, fakeClient, json } from "./fixtures.js";
import {
  connectionOf,
  jsonAnswer,
  keyID,
  wispOrganizationID,
} from "./signedFakes.js";

export const pendingUntil = "2026-12-02T10:00:00.000Z";
export const secret = `wek_${keyID}_c2VjcmV0`;

export const pendingRow = apiKey({
  keyID,
  name: "web backend",
  state: "pending",
  createdByMember: "user_ada",
  createdAt: "2026-12-01T10:00:00.000Z",
  pendingUntil,
});

export function organizationOf(
  hasPasskeys: boolean,
): Outcome<WispOrganization> {
  return {
    kind: "ok",
    value: {
      organizationID: wispOrganizationID,
      name: "Acme",
      hasRecoveryKey: true,
      hasPasskeys, monthlyTokenLimit: 50_000_000, selfService: false, passkeyOwned: false, limitRequestedAt: null,
    },
  };
}

export function decisionService(answer: () => Response | Promise<Response>) {
  return vi.fn<typeof fetch>(async () => answer());
}

export function approved(): Response {
  return jsonAnswer(200, {
    keyID,
    name: "web backend",
    assistantIDs: null,
    createdByMember: "user_ada",
    createdAt: "2026-12-01T10:00:00.000Z",
    key: secret,
  });
}

/*
 * Renders the API keys screen with one pending key and opens its approval
 * dialog. Returns the dialog scope and the management client, whose requests
 * count the list reloads.
 */
export async function openApproval(
  inner: typeof fetch,
  options: {
    organization?: Outcome<WispOrganization> | "none";
    listAPIKeys?: () => Promise<Outcome<APIKey[]>>;
  } = {},
) {
  const client = fakeClient((request) => {
    if (request.path === "/v1/assistants") {
      return json(200, { assistants: [] });
    }
    return json(200, { apiKeys: [pendingRow] });
  });
  const organization = options.organization ?? organizationOf(false);
  let readOrganization: (() => Promise<Outcome<WispOrganization>>) | undefined;
  if (organization !== "none") {
    readOrganization = async () => organization;
  }
  render(
    <APIKeysScreen
      api={createManagementAPI(client)}
      connection={{
        ...connectionOf(inner),
        readOrganization,
        listAPIKeys: options.listAPIKeys,
      }}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Approve web backend" }),
  );
  const dialog = within(screen.getByRole("dialog"));
  await waitFor(() =>
    expect(dialog.queryByText("Reading the Organization…")).toBeNull(),
  );
  const lists = () =>
    client.requests.filter((request) => request.path === "/v1/api-keys").length;
  return { dialog, lists };
}
