import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expectNoPrivateKey } from "./keyFileHarness.js";
import {
  clerk,
  openMembers,
  openMenu,
  signedDecision,
  signFromMenu,
} from "./membersHarness.js";
import { answering, connectionOf } from "./signedFakes.js";

vi.mock(
  "@clerk/react",
  async () => (await import("./membersHarness.js")).clerkModule,
);

afterEach(() => {
  cleanup();
  clerk.destroy.mockReset();
  clerk.revalidateMembers.mockClear();
});

function menuItems(name: string): string[] {
  const items = openMenu(name)
    .getAllByRole("menuitem")
    .map((item) => item.textContent ?? "");
  fireEvent.keyDown(document, { key: "Escape" });
  return items;
}

describe("the Members table", () => {
  it("shows one line per name, the email only under a real name, initials and the access state", async () => {
    await openMembers(undefined);
    expect(screen.getByText("Bob")).toBeTruthy();
    expect(screen.getByText("bob@acme.test")).toBeTruthy();
    expect(screen.getAllByText("cy@acme.test")).toHaveLength(1);
    expect(screen.getByText("AL")).toBeTruthy();
    expect(screen.getByText("C")).toBeTruthy();
    expect(screen.getByText("user_Bob")).toBeTruthy();
    expect(screen.getAllByText("Unknown")).toHaveLength(4);
    expect(screen.getAllByText("Invited")).toHaveLength(2);
    expect(menuItems("Bob")).toEqual([
      "Copy user ID",
      "Remove from Organization",
    ]);
  });

  it("hides the invitations, the roles and the removal from a Member without the Manage members permission", async () => {
    const permissions = clerk.permissions;
    clerk.permissions = ["org:sys_memberships:read"];
    try {
      await openMembers(undefined);
      expect(screen.queryByRole("button", { name: "Invite" })).toBeNull();
      expect(screen.queryByRole("combobox", { name: "Role for Bob" })).toBeNull();
      expect(screen.queryByText("Invited")).toBeNull();
      expect(screen.queryByRole("button", { name: "Actions for Member" })).toBeNull();
      expect(screen.getAllByText("Member").length).toBeGreaterThan(0);
      expect(menuItems("Bob")).toEqual(["Copy user ID"]);
    } finally {
      clerk.permissions = permissions;
    }
  });

  it("opens the row menu in the document body, and closes it on Escape", async () => {
    await openMembers(connectionOf(answering(204)));
    const menu = screen.getByRole("button", { name: "Actions for Bob" });
    fireEvent.click(menu);
    const opened = screen.getByRole("menu", { name: "Actions for Bob" });
    expect(opened.parentElement).toBe(document.body);
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("table").contains(opened)).toBe(false);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("copies the user ID from the row and the menu, and keeps the current user in the Organization", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    await openMembers(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Copy user_Cy" }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("user_Cy"));
    expect(await screen.findByText("Copied")).toBeTruthy();
    fireEvent.click(
      openMenu("Bob").getByRole("menuitem", { name: "Copy user ID" }),
    );
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("user_Bob"));
    expect(
      await screen.findByRole("menuitem", { name: "Copied" }),
    ).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    const own = openMenu("Ada L").getByRole("menuitem", {
      name: "Remove from Organization",
    });
    expect(own).toHaveProperty("disabled", true);
  });

  it("removes a Member from the Organization after a confirmation, and explains a failure", async () => {
    await openMembers(undefined);
    clerk.destroy.mockRejectedValueOnce(new Error("refused"));
    fireEvent.click(
      openMenu("Bob").getByRole("menuitem", {
        name: "Remove from Organization",
      }),
    );
    const dialog = within(
      screen.getByRole("dialog", { name: "Remove Bob from the Organization?" }),
    );
    fireEvent.click(dialog.getByRole("button", { name: "Remove" }));
    expect(
      await dialog.findByText("The member could not be removed."),
    ).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Remove" }));
    await vi.waitFor(() => expect(clerk.revalidateMembers).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(clerk.destroy).toHaveBeenCalledTimes(2);
  });

  it("revokes an invitation after a confirmation, and explains a failure", async () => {
    await openMembers(undefined);
    clerk.revoke.mockRejectedValueOnce(new Error("refused"));
    fireEvent.click(
      openMenu("gus@acme.test").getByRole("menuitem", {
        name: "Revoke invitation",
      }),
    );
    const dialog = within(
      screen.getByRole("dialog", {
        name: "Revoke the invitation of gus@acme.test?",
      }),
    );
    fireEvent.click(dialog.getByRole("button", { name: "Revoke" }));
    expect(
      await dialog.findByText("The invitation could not be revoked."),
    ).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Revoke" }));
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(clerk.revoke).toHaveBeenCalledTimes(2);
  });
});

describe("approving and revoking access from the row menu", () => {
  it("signs each decision in a dialog", async () => {
    const inner = answering(204);
    await openMembers(connectionOf(inner));
    expect(menuItems("Member")).toEqual(["Remove from Organization"]);
    fireEvent.click(
      openMenu("Bob").getByRole("menuitem", { name: "Approve access" }),
    );
    const first = within(screen.getByRole("dialog", { name: "Approve Bob" }));
    expect(first.getByText("user_Bob")).toBeTruthy();
    fireEvent.click(first.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(inner).not.toHaveBeenCalled();
    const approving = await signFromMenu(
      "Bob",
      "Approve access",
      "Approve Bob",
    );
    const approve = approving.dialog.getByRole("button", { name: "Approve" });
    expect(approve.className).toBe("cta-button");
    fireEvent.click(approve);
    expect(await screen.findByText("Approved")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(menuItems("Bob")).not.toContain("Approve access");
    const approval = signedDecision(inner, 0, approving.key.publicKey);
    expect(approval.sent).toMatchObject({
      memberUserID: "user_Bob",
      decision: "approve",
    });
    expect(approval.valid).toBe(true);
    const revoking = await signFromMenu(
      "Ada L",
      "Revoke access",
      "Revoke access of Ada L",
    );
    const revoke = revoking.dialog.getByRole("button", { name: "Revoke" });
    expect(revoke.className).toBe("danger-solid");
    fireEvent.click(revoke);
    expect(await screen.findByText("Waiting for approval")).toBeTruthy();
    expect(menuItems("Ada L")).not.toContain("Revoke access");
    const removal = signedDecision(inner, 1, revoking.key.publicKey);
    expect(removal.sent).toMatchObject({
      memberUserID: "user_Ada",
      decision: "remove",
    });
    expect(removal.valid).toBe(true);
    expectNoPrivateKey(inner, [approving.key.pem, revoking.key.pem]);
  });

  it("offers only the decision that changes the listed access", async () => {
    const listApprovedMembers = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: ["user_Ada"] }),
    );
    await openMembers({ ...connectionOf(answering(204)), listApprovedMembers });
    expect(await screen.findByText("Approved")).toBeTruthy();
    expect(screen.getAllByText("Waiting for approval")).toHaveLength(2);
    expect(menuItems("Ada L")).toEqual([
      "Revoke access",
      "Copy user ID",
      "Remove from Organization",
    ]);
    expect(menuItems("Bob")).toEqual([
      "Approve access",
      "Copy user ID",
      "Remove from Organization",
    ]);
    expect(listApprovedMembers).toHaveBeenCalledOnce();
  });

  it("explains a refusal in the dialog, keeps the decision, and closes on Escape", async () => {
    const inner = answering(404, { error: "memberNotFound" });
    await openMembers(connectionOf(inner));
    const { dialog } = await signFromMenu(
      "Bob",
      "Approve access",
      "Approve Bob",
    );
    fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
    expect(
      await dialog.findByText(/not a Member of the linked Clerk Organization/),
    ).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(menuItems("Bob")).toContain("Approve access");
  });
});
