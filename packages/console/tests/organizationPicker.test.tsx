import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  memberships: [] as { organization: { id: string; name: string } }[],
  setActive: vi.fn(async (_choice: { organization: string }) => undefined),
}));

vi.mock("@clerk/react", () => ({
  useOrganization: () => ({ organization: { id: "org_A", name: "Acme" } }),
  useOrganizationList: () => ({
    userMemberships: { data: state.memberships },
    setActive: state.setActive,
  }),
  useClerk: () => ({ signOut: async () => undefined }),
}));

const { OrganizationPicker } = await import("../src/organizationPicker.js");

afterEach(() => {
  cleanup();
});

describe("the Organization in the setup title", () => {
  it("is plain text when the user has one Organization", () => {
    state.memberships = [{ organization: { id: "org_A", name: "Acme" } }];
    render(<OrganizationPicker />);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("Acme")).toBeTruthy();
  });

  it("switches the active Organization when the user has several", () => {
    state.memberships = [
      { organization: { id: "org_A", name: "Acme" } },
      { organization: { id: "org_B", name: "Beta" } },
    ];
    render(<OrganizationPicker />);
    fireEvent.click(
      screen.getByRole("combobox", { name: "Clerk Organization" }),
    );
    fireEvent.click(screen.getByRole("option", { name: "Beta" }));
    expect(state.setActive).toHaveBeenCalledWith({ organization: "org_B" });
  });
});
