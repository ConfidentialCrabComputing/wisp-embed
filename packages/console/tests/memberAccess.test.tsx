import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import {
  memberDecisionMessage,
  memberDecisionRequestSchema,
} from "@usewisp/embed-protocol/onboarding";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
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

const clerk = vi.hoisted(() => {
  const update = vi.fn(async () => undefined);
  const destroy = vi.fn(async () => undefined);
  const member = (userID: string, firstName: string, lastName: string) => ({
    id: userID,
    role: "org:member",
    createdAt: new Date("2026-11-01T00:00:00.000Z"),
    publicUserData: {
      userId: userID,
      firstName,
      lastName,
      identifier: `${firstName.toLowerCase()}@acme.test`,
    },
    update,
    destroy,
  });
  return {
    update,
    destroy,
    leave: vi.fn(async () => undefined),
    inviteMembers: vi.fn(async () => undefined),
    revoke: vi.fn(async () => undefined),
    fetchNext: vi.fn(),
    revalidateMembers: vi.fn(async () => undefined),
    revalidateInvitations: vi.fn(async () => undefined),
    members: [
      member("user_Ada", "Ada", "L"),
      member("user_Bob", "Bob", ""),
      { ...member("user_Cy", "", ""), publicUserData: { userId: "user_Cy", identifier: "cy@acme.test" } },
      { ...member("user_Dee", "", ""), publicUserData: undefined },
    ],
  };
});

vi.mock("@clerk/react", () => ({
  useOrganization: () => ({
    organization: {
      id: "org_A",
      name: "Acme",
      membersCount: 2,
      inviteMembers: clerk.inviteMembers,
    },
    membership: { destroy: clerk.leave },
    memberships: {
      data: clerk.members,
      hasNextPage: true,
      fetchNext: clerk.fetchNext,
      revalidate: clerk.revalidateMembers,
    },
    invitations: {
      data: [
        {
          id: "i1",
          emailAddress: "fay@acme.test",
          role: "org:admin",
          createdAt: new Date("2026-11-03T00:00:00.000Z"),
          revoke: clerk.revoke,
        },
        {
          id: "i2",
          emailAddress: "gus@acme.test",
          role: "org:member",
          createdAt: new Date("2026-11-04T00:00:00.000Z"),
          revoke: clerk.revoke,
        },
      ],
      revalidate: clerk.revalidateInvitations,
    },
  }),
  useUser: () => ({ user: { id: "user_Ada" } }),
}));

const { MembersScreen } = await import("../src/membersScreen.js");
const { SelfApproval } = await import("../src/memberAccess.js");

afterEach(() => {
  cleanup();
});

async function openMembers(inner: InnerFetch) {
  render(<MembersScreen connection={connectionOf(inner)} />);
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Organization" })).getByRole(
      "button",
      { name: "Members" },
    ),
  );
  expect(
    screen.getByText(
      /lets in only the Members that the enrollment key or one of\s+its passkeys approved/,
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Approve Bob" })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", {
      name: "Approve or remove Members in the browser",
    }),
  );
  const key = cliKeyFile();
  await fillSigner(
    within(document.body),
    "Enrollment key file",
    key.file,
    wispOrganizationID,
  );
  return key;
}

function signedDecision(inner: InnerFetch, index: number, publicKey: string) {
  const sent = memberDecisionRequestSchema.options[0].parse(sentBodies(inner)[index]);
  const valid = verifies(
    memberDecisionMessage(
      wispOrganizationID,
      fromB64u(sent.requestID) ?? new Uint8Array(0),
      sent.timestamp,
      sent,
    ),
    publicKey,
    sent.signature,
  );
  return { sent, valid };
}

describe("approving and removing Members in the browser", () => {
  it("approves and removes a Member after a confirmation with the user ID", async () => {
    const inner = answering(204);
    const key = await openMembers(inner);
    expect(screen.getByRole("button", { name: "Approve cy@acme.test" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve Member" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy user_Bob" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve Bob" }));
    expect(screen.getByText(/Approve Bob \(/).textContent).toContain("user_Bob");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(inner).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Approve Bob" }));
    expect(screen.getByRole("button", { name: "Confirm" }).className).toBe(
      "cta-button",
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("Approved")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve Bob" })).toBeNull();
    const approval = signedDecision(inner, 0, key.publicKey);
    expect(approval.sent).toMatchObject({
      memberUserID: "user_Bob",
      decision: "approve",
    });
    expect(approval.valid).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Remove access of Ada L" }),
    );
    expect(screen.getByText(/Remove the access of Ada L/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirm" }).className).toBe(
      "danger-solid",
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("Waits for approval")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Remove access of Ada L" }),
    ).toBeNull();
    const removal = signedDecision(inner, 1, key.publicKey);
    expect(removal.sent).toMatchObject({
      memberUserID: "user_Ada",
      decision: "remove",
    });
    expect(removal.valid).toBe(true);
    expectNoPrivateKey(inner, [key.pem]);
  });

  it("shows who the enrollment key approved, and offers only the decision that changes it", async () => {
    const listApprovedMembers = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: ["user_Ada"] }),
    );
    render(<MembersScreen connection={{ ...connectionOf(answering(204)), listApprovedMembers }} />);
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "Organization" })).getByRole("button", { name: "Members" }),
    );
    expect(await screen.findByText("Approved")).toBeTruthy();
    expect(screen.getAllByText("Waits for approval")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Approve Ada L" })).toBeNull();
    const key = cliKeyFile();
    fireEvent.click(screen.getByRole("button", { name: "Approve or remove Members in the browser" }));
    await fillSigner(within(document.body), "Enrollment key file", key.file, wispOrganizationID);
    expect(await screen.findByRole("button", { name: "Remove access of Ada L" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve Ada L" })).toBeNull();
    expect(screen.getByRole("button", { name: "Approve Bob" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove access of Bob" })).toBeNull();
    expect(listApprovedMembers).toHaveBeenCalledOnce();
  });

  it("keeps both decisions when two requests are in flight at once", async () => {
    const pending: ((answer: Response) => void)[] = [];
    const inner = vi.fn<typeof fetch>(() => new Promise<Response>((resolve) => pending.push(resolve)));
    await openMembers(inner);
    fireEvent.click(screen.getByRole("button", { name: "Approve Bob" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    fireEvent.click(screen.getByRole("button", { name: "Approve cy@acme.test" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Confirm" })[1] as HTMLElement);
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    pending[1]?.(new Response(null, { status: 204 }));
    expect(await screen.findByText("Approved")).toBeTruthy();
    pending[0]?.(new Response(null, { status: 204 }));
    await vi.waitFor(() => expect(screen.getAllByText("Approved")).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "Approve Bob" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve cy@acme.test" })).toBeNull();
  });

  it("explains a refusal, and hides the buttons once the panel closes", async () => {
    const inner = answering(404, { error: "memberNotFound" });
    await openMembers(inner);
    fireEvent.click(screen.getByRole("button", { name: "Approve Bob" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(
      await screen.findByText(/not a Member of the linked Clerk Organization/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("button", { name: "Approve Bob" })).toBeNull();
  });
});

describe("the Member signing authority", () => {
  it("ends when the Member leaves the Members view", async () => {
    await openMembers(answering(204));
    expect(screen.getByRole("button", { name: "Approve Bob" })).toBeTruthy();
    const nav = within(screen.getByRole("navigation", { name: "Organization" }));
    fireEvent.click(nav.getByRole("button", { name: "General" }));
    fireEvent.click(nav.getByRole("button", { name: "Members" }));
    expect(screen.queryByRole("button", { name: "Approve Bob" })).toBeNull();
  });
});

describe("the Clerk Member management next to the browser approval", () => {
  it("searches, changes a role, removes a Member, invites, revokes an invitation, loads more and leaves", async () => {
    render(<MembersScreen />);
    fireEvent.click(screen.getByRole("button", { name: "Leave organization" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Leave organization" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm leave" }));
    expect(clerk.leave).toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "Organization" })).getByRole(
        "button",
        { name: "Members" },
      ),
    );
    expect(
      screen.queryByRole("button", { name: "Approve or remove Members in the browser" }),
    ).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("Search"), {
      target: { value: "bob" },
    });
    expect(screen.queryByText("Ada L")).toBeNull();
    fireEvent.change(screen.getByLabelText("Role for Bob"), {
      target: { value: "org:admin" },
    });
    expect(clerk.update).toHaveBeenCalledWith({ role: "org:admin" });
    fireEvent.click(screen.getByRole("button", { name: "Actions for Bob" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Remove member" })[0] as HTMLElement);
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
    expect(await screen.findByText("fay@acme.test")).toBeTruthy();
    expect(screen.getByText("Admin")).toBeTruthy();
    expect(screen.getAllByText("Member").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Actions for fay@acme.test" }));
    fireEvent.click(screen.getByRole("button", { name: "Revoke invitation" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Revoke invitation" })[0] as HTMLElement);
    await vi.waitFor(() => expect(clerk.revoke).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("tab", { name: /Members/ }));
    expect(screen.getByText("Bob")).toBeTruthy();
  });
});

describe("a Member who waits for approval and holds the enrollment key", () => {
  it("approves themself with the key file, and reports a refusal", async () => {
    const onApproved = vi.fn();
    const inner = answering(401, { error: "unauthenticated" });
    render(<SelfApproval connection={connectionOf(inner)} memberUserID="user_Me" onApproved={onApproved} />);
    fireEvent.click(screen.getByRole("button", { name: "I hold the enrollment key or a passkey" }));
    const approve = screen.getByRole("button", { name: "Approve me" }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    const key = cliKeyFile();
    await fillSigner(within(document.body), "Enrollment key file", key.file, wispOrganizationID);
    fireEvent.click(approve);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(onApproved).not.toHaveBeenCalled();
    inner.mockResolvedValue(new Response(null, { status: 204 }));
    fireEvent.click(approve);
    await vi.waitFor(() => expect(onApproved).toHaveBeenCalledOnce());
    const approval = signedDecision(inner, 1, key.publicKey);
    expect(approval.sent).toMatchObject({ memberUserID: "user_Me", decision: "approve" });
    expect(approval.valid).toBe(true);
    expectNoPrivateKey(inner, [key.pem]);
  });
});
