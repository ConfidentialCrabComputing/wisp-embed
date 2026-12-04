import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cliKeyFile,
  expectNoPrivateKey,
  fillSigner,
} from "./keyFileHarness.js";
import { clerk, signedDecision } from "./membersHarness.js";
import { answering, connectionOf, wispOrganizationID } from "./signedFakes.js";

vi.mock(
  "@clerk/react",
  async () => (await import("./membersHarness.js")).clerkModule,
);

const { MembersScreen } = await import("../src/membersScreen.js");
const { SelfApproval } = await import("../src/memberAccess.js");

afterEach(() => {
  cleanup();
});

describe("the Clerk Member management next to the browser approval", () => {
  it("changes a role, removes a Member, invites, revokes an invitation and loads more", async () => {
    render(<MembersScreen />);
    expect(
      screen.queryByRole("button", {
        name: "Approve or remove Members in the browser",
      }),
    ).toBeNull();
    expect(screen.queryByPlaceholderText("Search")).toBeNull();
    fireEvent.click(screen.getByRole("combobox", { name: "Role for Bob" }));
    fireEvent.click(
      within(screen.getByRole("listbox", { name: "Role for Bob" })).getByRole(
        "option",
        { name: "Admin" },
      ),
    );
    expect(clerk.update).toHaveBeenCalledWith({ role: "org:admin" });
    await vi.waitFor(() => expect(clerk.revalidateMembers).toHaveBeenCalled());
    clerk.revalidateMembers.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Actions for Bob" }));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Remove from Organization" }),
    );
    fireEvent.click(
      within(
        screen.getByRole("dialog", {
          name: "Remove Bob from the Organization?",
        }),
      ).getByRole("button", {
        name: "Remove",
      }),
    );
    await vi.waitFor(() => expect(clerk.revalidateMembers).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Load more members" }));
    expect(clerk.fetchNext).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Invite" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Invite" }));
    fireEvent.change(screen.getByLabelText("Email addresses"), {
      target: { value: "dee@acme.test, eve@acme.test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send invitations" }));
    await vi.waitFor(() =>
      expect(clerk.inviteMembers).toHaveBeenCalledWith({
        emailAddresses: ["dee@acme.test", "eve@acme.test"],
        role: "org:member",
      }),
    );
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByText("fay@acme.test")).toBeTruthy();
    expect(screen.getByText("Bob")).toBeTruthy();
    expect(screen.getAllByText("Invited")).toHaveLength(2);
    expect(screen.getByText("Admin", { selector: "td" })).toBeTruthy();
    expect(screen.getByText("2 Members · 2 invited")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for fay@acme.test" }),
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Revoke invitation" }),
    );
    const revoke = within(
      screen.getByRole("dialog", {
        name: "Revoke the invitation of fay@acme.test?",
      }),
    );
    fireEvent.click(revoke.getByRole("button", { name: "Revoke" }));
    await vi.waitFor(() => expect(clerk.revoke).toHaveBeenCalled());
    await vi.waitFor(() =>
      expect(clerk.revalidateInvitations).toHaveBeenCalled(),
    );
  });
});

describe("a Member who waits for approval and holds the enrollment key", () => {
  it("approves themself with the key file, and reports a refusal", async () => {
    const onApproved = vi.fn();
    const inner = answering(401, { error: "unauthenticated" });
    render(
      <SelfApproval
        connection={connectionOf(inner)}
        memberUserID="user_Me"
        onApproved={onApproved}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "I hold the enrollment key or a passkey",
      }),
    );
    const dialog = within(
      screen.getByRole("dialog", { name: "Approve yourself" }),
    );
    const approve = dialog.getByRole("button", {
      name: "Approve me",
    }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    const key = cliKeyFile();
    await fillSigner(
      dialog,
      "Enrollment key file",
      key.file,
      wispOrganizationID,
    );
    fireEvent.click(approve);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(onApproved).not.toHaveBeenCalled();
    inner.mockResolvedValue(new Response(null, { status: 204 }));
    fireEvent.click(approve);
    await vi.waitFor(() => expect(onApproved).toHaveBeenCalledOnce());
    expect(screen.queryByRole("dialog")).toBeNull();
    const approval = signedDecision(inner, 1, key.publicKey);
    expect(approval.sent).toMatchObject({
      memberUserID: "user_Me",
      decision: "approve",
    });
    expect(approval.valid).toBe(true);
    expectNoPrivateKey(inner, [key.pem]);
  });
});
