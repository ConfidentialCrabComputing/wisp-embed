import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clerk } from "./membersHarness.js";

vi.mock(
  "@clerk/react",
  async () => (await import("./membersHarness.js")).clerkModule,
);

const { OrganizationModal } = await import("../src/organizationModal.js");

afterEach(() => {
  cleanup();
  clerk.leave.mockReset();
  clerk.setActive.mockClear();
});

describe("the Organization modal of the user menu", () => {
  it("leaves the Organization with the user's own membership, after a confirmation", async () => {
    const onClose = vi.fn();
    render(<OrganizationModal onClose={onClose} />);
    expect(screen.getByRole("dialog", { name: "Organization" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Leave organization" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(clerk.leave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Leave organization" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm leave" }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(clerk.leave).toHaveBeenCalledWith("org_A");
    expect(clerk.setActive).toHaveBeenCalledWith({ organization: null });
  });

  it("explains a refusal and stays open", async () => {
    clerk.leave.mockRejectedValueOnce(new Error("last admin"));
    const onClose = vi.fn();
    render(<OrganizationModal onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Leave organization" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm leave" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /could not leave/,
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(clerk.setActive).not.toHaveBeenCalled();
  });
});
