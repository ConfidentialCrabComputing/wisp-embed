import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { keyDecisionRequestSchema } from "@usewisp/embed-protocol/keyApproval";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EnrollmentKeyScreen } from "../src/enrollmentKeyScreen.js";
import { createManagementAPI } from "../src/managementAPI.js";
import type { Outcome, WispOrganization } from "../src/managementAPI.js";
import { fakeClient, json } from "./fixtures.js";
import { openApproval } from "./approvalHarness.js";
import { chooseKeyFile, cliKeyFile } from "./keyFileHarness.js";
import {
  answering,
  connectionOf,
  sentBodies,
  wispOrganizationID,
} from "./signedFakes.js";

afterEach(() => {
  cleanup();
});

const organization = {
  organizationID: wispOrganizationID,
  name: "Acme",
  hasRecoveryKey: false,
  hasPasskeys: false, monthlyTokenLimit: 50_000_000, selfService: false, passkeyOwned: false, limitRequestedAt: null,
};

function reading(outcome: Outcome<WispOrganization>) {
  return vi.fn(async () => outcome);
}

describe("the Wisp Organization ID in the signing flows", () => {
  it("reads the Organization with GET /v1/organization", async () => {
    const client = fakeClient(() => json(200, organization));
    expect(await createManagementAPI(client).readOrganization()).toEqual({
      kind: "ok",
      value: organization,
    });
    expect(client.requests).toEqual([
      { method: "GET", path: "/v1/organization" },
    ]);
  });

  it("signs a key decision with the ID of the Organization read for an approved Member", async () => {
    const inner = answering(404, { error: "apiKeyNotFound" });
    const { dialog } = await openApproval(inner, {
      organization: { kind: "ok", value: organization },
    });
    await chooseKeyFile(dialog, "Enrollment key file", cliKeyFile().file);
    fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
    await dialog.findByText(/does not exist anymore/);
    expect(
      keyDecisionRequestSchema.options[0].parse(sentBodies(inner)[0])
        .organizationID,
    ).toBe(wispOrganizationID);
  });

  it("falls back to the editable field when the read fails or answers no ID", async () => {
    const failed = reading({ kind: "unknown" });
    render(
      <EnrollmentKeyScreen
        connection={{
          ...connectionOf(answering(204)),
          readOrganization: failed,
        }}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Set up" }));
    const recovery = within(
      screen.getByRole("region", { name: "Set the recovery key" }),
    );
    expect(
      await recovery.findByRole("textbox", { name: "Wisp Organization ID" }),
    ).toBeTruthy();
    expect(
      recovery.getByText(/showed this ID when the\s+Organization was created/),
    ).toBeTruthy();
    cleanup();
    const malformed = reading({
      kind: "ok",
      value: { name: "Acme" } as WispOrganization,
    });
    render(
      <EnrollmentKeyScreen
        connection={{
          ...connectionOf(answering(204)),
          readOrganization: malformed,
        }}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Replace" }));
    await waitFor(() =>
      expect(
        screen.getAllByRole("textbox", { name: "Wisp Organization ID" }),
      ).toHaveLength(1),
    );
  });
});
