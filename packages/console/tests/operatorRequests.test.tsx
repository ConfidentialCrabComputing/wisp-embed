import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import { afterEach, describe, expect, it } from "vitest";
import { formatDateTime } from "../src/formatting.js";
import { createOperatorAPI } from "../src/operatorAPI.js";
import type { OperatorOrganization } from "../src/operatorAPI.js";
import { OperatorOrganizationsScreen } from "../src/operatorOrganizationsScreen.js";
import { fakeClient, json } from "./fixtures.js";
import type { Answer } from "./fixtures.js";

afterEach(() => {
  cleanup();
});

const fingerprint = "abcd-ef01-2345-6789-abcd-ef01-2345-6789";
const requestedID = "44444444-4444-4444-8444-444444444444";

function organization(
  overrides: Partial<OperatorOrganization> = {},
): OperatorOrganization {
  return {
    organizationID: "11111111-1111-4111-8111-111111111111",
    name: "Northbook",
    monthlyTokenLimit: 1_000_000,
    clerkOrganizationID: null,
    createdAt: "2026-11-01T10:00:00.000Z",
    approved: true,
    enrollmentFingerprint: null,
    selfService: false,
    limitRequestedAt: null,
    ...overrides,
  };
}

const pending = organization({
  organizationID: requestedID,
  name: "Fernhill",
  monthlyTokenLimit: 0,
  approved: false,
  enrollmentFingerprint: fingerprint,
});

function renderScreen(
  listed: () => OperatorOrganization[],
  answer: (request: ManagementRequest) => Answer | undefined = () => undefined,
) {
  const client = fakeClient(
    (request) => answer(request) ?? json(200, { organizations: listed() }),
  );
  render(<OperatorOrganizationsScreen api={createOperatorAPI(client)} />);
  return client;
}

function lists(client: ReturnType<typeof fakeClient>): number {
  return client.requests.filter((request) => request.method === "GET").length;
}

function requests() {
  return within(screen.getByRole("region", { name: "Requests" }));
}

async function card(name = "Fernhill") {
  return within(await screen.findByRole("listitem", { name }));
}

function writes(client: ReturnType<typeof fakeClient>): ManagementRequest[] {
  return client.requests.filter((request) => request.method !== "GET");
}

describe("the Operator's Requests", () => {
  it("lists each pending Organization with its ID, date and fingerprint, apart from the approved ones", async () => {
    renderScreen(() => [organization(), pending]);
    const request = await card();
    expect(request.getByText(requestedID)).toBeTruthy();
    expect(
      request.getByRole("button", { name: `Copy ${requestedID}` }),
    ).toBeTruthy();
    expect(request.getByText(formatDateTime(pending.createdAt))).toBeTruthy();
    expect(request.getByText(fingerprint).tagName).toBe("CODE");
    expect(request.getByText(/channel you already trust/)).toBeTruthy();
    const table = within(screen.getByRole("table", { name: "Organizations" }));
    expect(table.queryByText("Fernhill")).toBeNull();
    expect(table.getByText("Northbook")).toBeTruthy();
    expect(table.queryByRole("button", { name: /Approve|Reject/ })).toBeNull();
    expect(requests().queryByText("Northbook")).toBeNull();
  });

  it("says when no request waits", async () => {
    renderScreen(() => [organization()]);
    expect(
      await screen.findByText("No request waits for approval."),
    ).toBeTruthy();
  });

  it("approves with the monthly limit and moves the Organization to the table", async () => {
    let approved = false;
    const client = renderScreen(
      () => [{ ...pending, approved, monthlyTokenLimit: 500 }],
      (request) => {
        if (request.method === "POST") {
          approved = true;
          return json(200, {
            ...pending,
            approved: true,
            monthlyTokenLimit: 500,
          });
        }
        return undefined;
      },
    );
    const request = await card();
    fireEvent.click(request.getByRole("button", { name: "Approve" }));
    expect(
      request.getByText("Write a whole number of tokens, 0 or more."),
    ).toBeTruthy();
    expect(writes(client)).toEqual([]);
    fireEvent.change(request.getByRole("textbox"), {
      target: { value: "500" },
    });
    fireEvent.click(request.getByRole("button", { name: "Approve" }));
    expect(
      await screen.findByText(
        "Approved Fernhill. Its first API key works now.",
      ),
    ).toBeTruthy();
    expect(writes(client)).toEqual([
      {
        method: "POST",
        path: `/v1/operator/organizations/${requestedID}/approval`,
        body: { monthlyTokenLimit: 500 },
      },
    ]);
    await waitFor(() => expect(requests().queryByRole("listitem")).toBeNull());
    expect(
      within(screen.getByRole("table", { name: "Organizations" })).getByText(
        "Fernhill",
      ),
    ).toBeTruthy();
  });

  it("rejects only after a confirmation", async () => {
    let rejected = false;
    const client = renderScreen(
      () => (rejected && []) || [pending],
      (request) => {
        if (request.method === "DELETE") {
          rejected = true;
          return new Response(null, { status: 204 });
        }
        return undefined;
      },
    );
    const request = await card();
    fireEvent.click(request.getByRole("button", { name: "Reject" }));
    expect(request.getByText(/Reject Fernhill\?/)).toBeTruthy();
    fireEvent.click(request.getByRole("button", { name: "Cancel" }));
    expect(writes(client)).toEqual([]);
    fireEvent.click(request.getByRole("button", { name: "Reject" }));
    fireEvent.click(request.getByRole("button", { name: "Confirm reject" }));
    expect(await screen.findByText("Rejected Fernhill.")).toBeTruthy();
    expect(writes(client)).toEqual([
      {
        method: "DELETE",
        path: `/v1/operator/organizations/${requestedID}/request`,
      },
    ]);
    expect(
      await screen.findByText("No request waits for approval."),
    ).toBeTruthy();
  });

  it("reloads the list when the request is already approved or gone", async () => {
    const answers = [
      json(409, { error: "organizationAlreadyApproved" }),
      json(404, { error: "organizationNotFound" }),
    ];
    const client = renderScreen(
      () => [pending],
      (request) => {
        if (request.method !== "GET") {
          return answers.shift();
        }
        return undefined;
      },
    );
    const request = await card();
    fireEvent.change(request.getByRole("textbox"), { target: { value: "1" } });
    fireEvent.click(request.getByRole("button", { name: "Approve" }));
    expect(
      await screen.findByText(
        "Fernhill: This Organization is already approved. The list was reloaded.",
      ),
    ).toBeTruthy();
    await waitFor(() => expect(lists(client)).toBe(2));
    fireEvent.click(request.getByRole("button", { name: "Reject" }));
    fireEvent.click(request.getByRole("button", { name: "Confirm reject" }));
    expect(
      await screen.findByText(
        "Fernhill: This Organization no longer exists. The list was reloaded.",
      ),
    ).toBeTruthy();
    await waitFor(() => expect(lists(client)).toBe(3));
  });

  it("asks to check the list when an approval or a rejection is not confirmed, and does not resend", async () => {
    const client = renderScreen(
      () => [pending],
      (request) => {
        if (request.method !== "GET") {
          return { failure: "responseLost" } as Answer;
        }
        return undefined;
      },
    );
    const request = await card();
    fireEvent.change(request.getByRole("textbox"), { target: { value: "1" } });
    fireEvent.click(request.getByRole("button", { name: "Approve" }));
    expect(
      await screen.findByText(
        /could not confirm whether Fernhill was approved/,
      ),
    ).toBeTruthy();
    await waitFor(() => expect(lists(client)).toBe(2));
    fireEvent.click(request.getByRole("button", { name: "Reject" }));
    fireEvent.click(request.getByRole("button", { name: "Confirm reject" }));
    expect(
      await screen.findByText(
        /could not confirm whether Fernhill was rejected/,
      ),
    ).toBeTruthy();
    await waitFor(() => expect(lists(client)).toBe(3));
    expect(writes(client)).toHaveLength(2);
  });

  it("keeps other refusals and service issues on the request", async () => {
    const answers = [
      json(400, {
        error: "invalidRequest",
        issues: [{ path: "monthlyTokenLimit", message: "Too large" }],
      }),
      json(401, { error: "unauthenticated" }),
    ];
    const client = renderScreen(
      () => [pending],
      (request) => {
        if (request.method === "POST") {
          return answers.shift();
        }
        return undefined;
      },
    );
    const request = await card();
    fireEvent.change(request.getByRole("textbox"), { target: { value: "1" } });
    fireEvent.click(request.getByRole("button", { name: "Approve" }));
    expect(await request.findByText("Too large")).toBeTruthy();
    fireEvent.click(request.getByRole("button", { name: "Approve" }));
    expect(
      await request.findByText(/not accepted as a Wisp Operator/),
    ).toBeTruthy();
    expect(lists(client)).toBe(1);
  });
});
