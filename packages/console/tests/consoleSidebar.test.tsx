import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const clerk = vi.hoisted(() => ({
  setActive: vi.fn(async () => undefined),
  memberships: [] as { organization: { id: string; name: string } }[],
}));

vi.mock("@clerk/react", () => ({
  useOrganization: () => ({
    organization: { id: "org_A", name: "Northwind" },
    membership: { roleName: "Admin" },
  }),
  useOrganizationList: () => ({
    userMemberships: { data: clerk.memberships },
    userInvitations: { data: [] },
    setActive: clerk.setActive,
  }),
  useUser: () => ({ user: undefined }),
  useClerk: () => ({
    openUserProfile: () => undefined,
    signOut: async () => undefined,
  }),
}));

const { ConsoleSidebar } = await import("../src/consoleSidebar.js");

afterEach(() => {
  cleanup();
  clerk.setActive.mockClear();
  clerk.memberships = [];
});

function openSwitcher(navigate = vi.fn()) {
  render(<ConsoleSidebar route={{ view: "assistants" }} navigate={navigate} />);
  fireEvent.click(screen.getByRole("button", { name: /Northwind/ }));
  return within(screen.getByRole("dialog", { name: "Organization switcher" }));
}

describe("the Console sidebar", () => {
  it("lists the other Organizations of the account and switches to one", () => {
    clerk.memberships = [
      { organization: { id: "org_A", name: "Northwind" } },
      { organization: { id: "org_B", name: "Fernhill" } },
    ];
    const switcher = openSwitcher();
    expect(switcher.queryByRole("button", { name: "Northwind" })).toBeNull();
    fireEvent.click(switcher.getByRole("button", { name: "Fernhill" }));
    expect(clerk.setActive).toHaveBeenCalledWith({ organization: "org_B" });
  });

  it("shows only the current Organization and Manage for a single Organization", () => {
    clerk.memberships = [{ organization: { id: "org_A", name: "Northwind" } }];
    const navigate = vi.fn();
    const switcher = openSwitcher(navigate);
    expect(
      switcher.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Manage"]);
    fireEvent.click(switcher.getByRole("button", { name: "Manage" }));
    expect(navigate).toHaveBeenCalledWith({ view: "members" });
  });

  it("offers to narrow or widen the menu, and keeps every item named when it is narrow", () => {
    const onToggleNarrow = vi.fn();
    const { container, rerender } = render(
      <ConsoleSidebar
        route={{ view: "usage" }}
        navigate={vi.fn()}
        onToggleNarrow={onToggleNarrow}
      />,
    );
    const menu = container.querySelector("aside") as HTMLElement;
    expect(menu.dataset.narrow).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Narrow the menu" }));
    expect(onToggleNarrow).toHaveBeenCalledTimes(1);
    rerender(
      <ConsoleSidebar
        route={{ view: "usage" }}
        navigate={vi.fn()}
        narrow
        onToggleNarrow={onToggleNarrow}
      />,
    );
    expect(menu.dataset.narrow).toBe("true");
    expect(screen.getByRole("button", { name: "Widen the menu" })).toBeTruthy();
    const nav = within(screen.getByRole("navigation", { name: "Console" }));
    expect(
      nav.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Assistants", "API keys", "Usage", "Usage groups", "Members", "Enrollment key"]);
    expect(screen.getByRole("button", { name: /Northwind/ })).toBeTruthy();
  });

  it("keeps its wide content while it moves, and names the toggle for where it goes", () => {
    const { container } = render(
      <ConsoleSidebar
        route={{ view: "usage" }}
        navigate={vi.fn()}
        narrow
        moving
        onToggleNarrow={vi.fn()}
      />,
    );
    const menu = container.querySelector("aside") as HTMLElement;
    expect(menu.dataset.narrow).toBeUndefined();
    expect(menu.dataset.moving).toBe("true");
    expect(screen.getByRole("button", { name: "Widen the menu" })).toBeTruthy();
  });

  it("offers no menu toggle without a handler", () => {
    render(<ConsoleSidebar route={{ view: "usage" }} navigate={vi.fn()} />);
    expect(
      screen.queryByRole("button", { name: "Narrow the menu" }),
    ).toBeNull();
  });

  it("marks the Assistants item as the current page for a Knowledge Base path", () => {
    render(
      <ConsoleSidebar
        route={{ view: "knowledgeBase", assistantID: "a1" }}
        navigate={vi.fn()}
      />,
    );
    const nav = within(screen.getByRole("navigation", { name: "Console" }));
    expect(
      nav
        .getByRole("button", { name: "Assistants" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it("closes the Organization and user popovers on a press outside, and keeps them on a press inside", () => {
    const switcher = openSwitcher();
    fireEvent.pointerDown(switcher.getByRole("button", { name: "Manage" }));
    expect(
      screen.getByRole("dialog", { name: "Organization switcher" }),
    ).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(
      screen.queryByRole("dialog", { name: "Organization switcher" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "User menu" }));
    expect(
      screen.getByRole("dialog", { name: "User menu popover" }),
    ).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("navigation", { name: "Console" }));
    expect(
      screen.queryByRole("dialog", { name: "User menu popover" }),
    ).toBeNull();
  });
});
