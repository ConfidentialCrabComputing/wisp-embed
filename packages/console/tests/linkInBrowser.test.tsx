import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import {
  consoleLinkMessage,
  consoleLinkRequestSchema,
} from "@usewisp/embed-protocol/onboarding";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LinkInBrowser } from "../src/linkInBrowser.js";
import {
  chooseKeyFile,
  cliKeyFile,
  expectNoPrivateKey,
  fillSigner,
} from "./keyFileHarness.js";
import {
  answering,
  connectionOf,
  sentBodies,
  verifies,
  wispOrganizationID,
} from "./signedFakes.js";
import type { InnerFetch } from "./signedFakes.js";

afterEach(() => {
  cleanup();
});

function open(inner: InnerFetch) {
  const onLinked = vi.fn();
  render(
    <LinkInBrowser
      connection={connectionOf(inner)}
      clerkOrganizationID="org_A"
      memberUserID="user_Member"
      onLinked={onLinked}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Link in the browser" }));
  return {
    onLinked,
    panel: within(screen.getByRole("generic", { name: "Link in the browser" })),
  };
}

describe("linking the Console in the browser", () => {
  it("shows both IDs, signs the link with the enrollment key file and reloads", async () => {
    const inner = answering(204);
    const { onLinked, panel } = open(inner);
    expect(panel.getByText("org_A")).toBeTruthy();
    expect(panel.getByText("user_Member")).toBeTruthy();
    const link = panel.getByRole("button", { name: "Link and approve me" });
    expect(link).toHaveProperty("disabled", true);
    const key = cliKeyFile();
    await fillSigner(
      panel,
      "Enrollment key file",
      key.file,
      wispOrganizationID.toUpperCase(),
    );
    fireEvent.click(link);
    await vi.waitFor(() => expect(onLinked).toHaveBeenCalled());
    const sent = consoleLinkRequestSchema.options[0].parse(sentBodies(inner)[0]);
    expect(sent).toMatchObject({
      organizationID: wispOrganizationID,
      clerkOrganizationID: "org_A",
      memberUserID: "user_Member",
    });
    expect(
      verifies(
        consoleLinkMessage(
          wispOrganizationID,
          fromB64u(sent.requestID) ?? new Uint8Array(0),
          sent.timestamp,
          sent,
        ),
        key.publicKey,
        sent.signature,
      ),
    ).toBe(true);
    expectNoPrivateKey(inner, [key.pem]);
  });

  it("waits for a valid Organization ID and refuses a file that is not an Ed25519 key", async () => {
    const inner = answering(204);
    const { panel } = open(inner);
    const link = panel.getByRole("button", { name: "Link and approve me" });
    await chooseKeyFile(panel, "Enrollment key file", cliKeyFile().file);
    fireEvent.change(panel.getByLabelText("Wisp Organization ID"), {
      target: { value: "not-an-id" },
    });
    expect(link).toHaveProperty("disabled", true);
    fireEvent.change(panel.getByLabelText("Enrollment key file"), {
      target: { files: [new File(["hello"], "notes.txt")] },
    });
    expect(await panel.findByText(/not an Ed25519 private key/)).toBeTruthy();
    fireEvent.change(panel.getByLabelText("Enrollment key file"), {
      target: { files: [] },
    });
    expect(await panel.findByText("No file chosen")).toBeTruthy();
    expect(inner).not.toHaveBeenCalled();
  });

  it("explains a refusal and closes on Cancel", async () => {
    const inner = answering(401, { error: "unauthenticated" });
    const { onLinked, panel } = open(inner);
    await fillSigner(
      panel,
      "Enrollment key file",
      cliKeyFile().file,
      wispOrganizationID,
    );
    fireEvent.click(panel.getByRole("button", { name: "Link and approve me" }));
    expect(await panel.findByText(/did not accept this key/)).toBeTruthy();
    expect(onLinked).not.toHaveBeenCalled();
    fireEvent.click(panel.getByRole("button", { name: "Cancel" }));
    expect(
      screen.getByRole("button", { name: "Link in the browser" }),
    ).toBeTruthy();
  });
});
