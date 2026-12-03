import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { consoleLinkRequestSchema } from "@usewisp/embed-protocol/onboarding";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CreatedTimeline } from "../src/createdTimeline.js";
import {
  answering,
  connectionOf,
  sentBodies,
  wispOrganizationID,
} from "./signedFakes.js";
import { installWebAuthn, uninstallWebAuthn } from "./webAuthnHarness.js";

afterEach(() => {
  cleanup();
  uninstallWebAuthn();
});

describe("the link after the creation", () => {
  it("signs with the passkey added during the creation, with no key file", async () => {
    const webAuthn = installWebAuthn();
    const inner = answering(204);
    const onLinked = vi.fn();
    render(
      <CreatedTimeline
        created={{
          organizationID: wispOrganizationID,
          name: "Acme",
          passkey: true,
          linked: false,
        }}
        clerkName="Acme"
        connection={connectionOf(inner)}
        clerkOrganizationID="org_A"
        memberUserID="user_Member"
        onLinked={onLinked}
      />,
    );
    const panel = within(
      screen.getByRole("generic", { name: "Link in the browser" }),
    );
    expect(
      panel
        .getByRole("radio", { name: "A passkey" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(panel.getByRole("button", { name: "Link and approve me" }));
    await vi.waitFor(() => expect(onLinked).toHaveBeenCalled());
    expect(webAuthn.get).toHaveBeenCalledTimes(1);
    const sent = consoleLinkRequestSchema.parse(sentBodies(inner)[0]);
    expect(sent).toMatchObject({
      organizationID: wispOrganizationID,
      clerkOrganizationID: "org_A",
      memberUserID: "user_Member",
    });
    expect(sent).toMatchObject({
      passkey: { credentialID: webAuthn.authenticator.credentialID },
    });
  });
});
