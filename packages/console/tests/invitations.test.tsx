import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

interface FakeInvitation {
  id: string;
  publicOrganizationData: { id: string; name: string };
  accept: () => Promise<unknown>;
}

const clerk = vi.hoisted(() => ({
  invitations: [] as FakeInvitation[],
  revalidate: vi.fn(async () => undefined),
  setActive: vi.fn(async () => undefined),
  signOut: vi.fn(async () => undefined),
}));

vi.mock("@clerk/react", () => ({
  useOrganizationList: () => ({
    userInvitations: { data: clerk.invitations, revalidate: clerk.revalidate },
    setActive: clerk.setActive,
  }),
  useUser: () => ({
    user: { primaryEmailAddress: { emailAddress: "alice@acme.test" } },
  }),
  useClerk: () => ({ signOut: clerk.signOut }),
}));

const { InvitationNotices } = await import("../src/invitations.js");

function invitation(accept: () => Promise<unknown>): FakeInvitation {
  return {
    id: "orginv_1",
    publicOrganizationData: { id: "org_Acme", name: "Acme" },
    accept,
  };
}

afterEach(() => {
  cleanup();
  clerk.invitations = [];
  vi.clearAllMocks();
});

describe("the invitations in the sidebar", () => {
  it("shows nothing without a pending invitation or an invitation link", () => {
    const { container } = render(<InvitationNotices openedLink={false} />);
    expect(container.innerHTML).toBe("");
  });

  it("joins a pending invitation and opens its Organization", async () => {
    const accept = vi.fn(async () => undefined);
    clerk.invitations = [invitation(accept)];
    render(<InvitationNotices openedLink={false} />);
    expect(screen.getByText("Acme")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    await vi.waitFor(() =>
      expect(clerk.setActive).toHaveBeenCalledWith({
        organization: "org_Acme",
      }),
    );
    expect(accept).toHaveBeenCalledOnce();
    expect(clerk.revalidate).toHaveBeenCalledOnce();
  });

  it("reports an invitation that could not be accepted", async () => {
    clerk.invitations = [invitation(() => Promise.reject(new Error("gone")))];
    render(<InvitationNotices openedLink={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /invitation to Acme could not be accepted/,
    );
    expect(clerk.setActive).not.toHaveBeenCalled();
  });

  it("warns about an invitation link opened while signed in, and signs out back to the link", () => {
    render(<InvitationNotices openedLink />);
    expect(screen.getByRole("status").textContent).toMatch(
      /signed in as alice@acme.test/,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(clerk.signOut).toHaveBeenCalledWith({
      redirectUrl: window.location.href,
    });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status")).toBeNull();
  });
});
