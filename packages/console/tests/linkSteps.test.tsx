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
import { LinkSteps } from "../src/linkSteps.js";
import {
  chooseKeyFile,
  cliKeyFile,
  expectNoPrivateKey,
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

function renderSteps(inner: InnerFetch) {
  const onLinked = vi.fn();
  const onBack = vi.fn();
  render(
    <LinkSteps
      connection={connectionOf(inner)}
      clerkOrganizationID="org_A"
      memberUserID="user_Member"
      onLinked={onLinked}
      onBack={onBack}
    />,
  );
  return { onLinked, onBack };
}

const continueButton = () => screen.getByRole("button", { name: "Continue" });

describe("linking an existing Wisp Organization in three steps", () => {
  it("asks for a valid ID, then the key file, then signs the link with the IDs it shows", async () => {
    const inner = answering(204);
    const { onLinked } = renderSteps(inner);
    expect(continueButton()).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Wisp Organization ID"), {
      target: { value: "not an ID" },
    });
    expect(continueButton()).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Wisp Organization ID"), {
      target: { value: wispOrganizationID },
    });
    fireEvent.click(continueButton());
    expect(continueButton()).toHaveProperty("disabled", true);
    const key = cliKeyFile();
    await chooseKeyFile(screen, "Enrollment key file", key.file);
    fireEvent.click(continueButton());
    const sheet = within(
      screen.getByRole("region", { name: "Check and link" }),
    );
    expect(sheet.getByText(wispOrganizationID)).toBeTruthy();
    expect(sheet.getByText("org_A")).toBeTruthy();
    expect(sheet.getByText("user_Member")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Link and approve me" }),
    );
    await vi.waitFor(() => expect(onLinked).toHaveBeenCalled());
    const sent = consoleLinkRequestSchema.options[0].parse(
      sentBodies(inner)[0],
    );
    expect(sent).toMatchObject({
      organizationID: wispOrganizationID,
      clerkOrganizationID: "org_A",
      memberUserID: "user_Member",
    });
    const message = consoleLinkMessage(
      wispOrganizationID,
      fromB64u(sent.requestID) ?? new Uint8Array(0),
      sent.timestamp,
      sent,
    );
    expect(verifies(message, key.publicKey, sent.signature)).toBe(true);
    expectNoPrivateKey(inner, [key.pem]);
  });

  it("goes one step back, asks for the key file again, and leaves from the first step", async () => {
    const { onBack } = renderSteps(answering(204));
    fireEvent.change(screen.getByLabelText("Wisp Organization ID"), {
      target: { value: wispOrganizationID },
    });
    fireEvent.click(continueButton());
    await chooseKeyFile(screen, "Enrollment key file", cliKeyFile().file);
    fireEvent.click(continueButton());
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("region", { name: "Sign the link" })).toBeTruthy();
    expect(continueButton()).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(
      screen.getByRole("region", { name: "Which Wisp Organization" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onBack).toHaveBeenCalled();
  });

  it("shows the refusal on the last step", async () => {
    const { onLinked } = renderSteps(
      answering(401, { error: "unauthenticated" }),
    );
    fireEvent.change(screen.getByLabelText("Wisp Organization ID"), {
      target: { value: wispOrganizationID },
    });
    fireEvent.click(continueButton());
    await chooseKeyFile(screen, "Enrollment key file", cliKeyFile().file);
    fireEvent.click(continueButton());
    fireEvent.click(
      screen.getByRole("button", { name: "Link and approve me" }),
    );
    expect(await screen.findByText(/did not accept this key/)).toBeTruthy();
    expect(onLinked).not.toHaveBeenCalled();
  });
});
