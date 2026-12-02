import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { pendingKeyReadRequestSchema } from "@usewisp/embed-protocol/keyApproval";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApproveInBrowser } from "../src/approveInBrowser.js";
import { EnrollmentKeyScreen } from "../src/enrollmentKeyScreen.js";
import { createManagementAPI } from "../src/managementAPI.js";
import type { Outcome, WispOrganization } from "../src/managementAPI.js";
import { fakeClient, json } from "./fixtures.js";
import { chooseKeyFile, cliKeyFile } from "./keyFileHarness.js";
import {
  answering,
  connectionOf,
  keyID,
  sentBodies,
  wispOrganizationID,
} from "./signedFakes.js";

afterEach(() => {
  cleanup();
});

const organization = { organizationID: wispOrganizationID, name: "Acme", hasRecoveryKey: false, hasPasskeys: false };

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

  it("shows the Organization read-only for an approved Member and signs with its ID", async () => {
    const inner = answering(404, { error: "apiKeyNotFound" });
    const readOrganization = reading({ kind: "ok", value: organization });
    render(
      <ApproveInBrowser
        connection={{ ...connectionOf(inner), readOrganization }}
        keyID={keyID}
        onApproved={vi.fn()}
        onDecided={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Approve in the browser" }),
    );
    const panel = within(
      screen.getByRole("generic", { name: "Approve in the browser" }),
    );
    expect(await panel.findByText("Acme")).toBeTruthy();
    expect(panel.getByText(wispOrganizationID)).toBeTruthy();
    expect(
      panel.queryByRole("textbox", { name: "Wisp Organization ID" }),
    ).toBeNull();
    await chooseKeyFile(panel, "Enrollment key file", cliKeyFile().file);
    fireEvent.click(panel.getByRole("button", { name: "Read the request" }));
    await panel.findByText(/does not exist anymore/);
    expect(
      pendingKeyReadRequestSchema.options[0].parse(sentBodies(inner)[0]).organizationID,
    ).toBe(wispOrganizationID);
    expect(readOrganization).toHaveBeenCalledTimes(1);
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
    const recovery = within(
      await screen.findByRole("region", { name: "Set the recovery key" }),
    );
    expect(
      await recovery.findByRole("textbox", { name: "Wisp Organization ID" }),
    ).toBeTruthy();
    expect(recovery.getByText(/showed this ID when the\s+Organization was created/)).toBeTruthy();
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
    await waitFor(() =>
      expect(
        screen.getAllByRole("textbox", { name: "Wisp Organization ID" }),
      ).toHaveLength(2),
    );
  });
});
