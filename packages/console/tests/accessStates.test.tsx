import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cliKeyFile, fillSigner } from "./keyFileHarness.js";
import { answering, serviceURL, wispOrganizationID } from "./signedFakes.js";
import { sealedFetch } from "../../sdk/tests/helpers/sealedFetch.js";

const clerk = vi.hoisted(() => ({
  organizationID: "org_A" as string | undefined,
  userID: "user_Member" as string | null,
}));

const service = vi.hoisted(() => ({
  refusal: undefined as { status: number; error: string } | undefined,
  paths: [] as string[],
}));

vi.mock("@clerk/react", () => ({
  Show: ({ when, children }: { when: string; children: ReactNode }) =>
    (when === "signed-in" && <>{children}</>) || null,
  SignIn: () => null,
  OrganizationSwitcher: () => null,
  useAuth: () => ({
    userId: clerk.userID,
    getToken: async () =>
      `e30.${btoa(JSON.stringify({ o: { id: clerk.organizationID } })).replace(/=+$/, "")}.c2ln`,
  }),
  useOrganization: () => ({
    organization:
      (clerk.organizationID && {
        id: clerk.organizationID,
        name: "Acme",
        membersCount: 1,
      }) ||
      null,
    memberships: { data: [], hasNextPage: false },
    invitations: { data: [] },
  }),
  useOrganizationList: () => ({ userMemberships: { data: [] } }),
  useUser: () => ({ user: undefined }),
  useClerk: () => ({
    openUserProfile: () => undefined,
    signOut: async () => undefined,
  }),
}));

vi.mock("@usewisp/embed-sdk/managementClient", () => ({
  createManagementClient: () => ({
    request: async (request: { path: string }) => {
      service.paths.push(request.path);
      if (service.refusal) {
        return Response.json(
          { error: service.refusal.error },
          { status: service.refusal.status },
        );
      }
      if (request.path === "/v1/models") {
        return Response.json({ models: [] });
      }
      if (request.path === "/v1/organization") {
        return Response.json({
          organizationID: "0f8fad5b-d9cb-469f-a165-70867728950e",
          name: "Acme Wisp",
        });
      }
      return Response.json({ assistants: [] });
    },
    status: "idle",
    close: () => undefined,
  }),
}));

const { Console } = await import("../src/console.js");

const copilot = { assistantID: "a1", tokenURL: "http://127.0.0.1:9/token" };

beforeEach(() => {
  window.history.replaceState(null, "", "/assistants");
  clerk.organizationID = "org_A";
  clerk.userID = "user_Member";
  service.refusal = undefined;
  service.paths.length = 0;
});

afterEach(() => {
  cleanup();
});

async function blockedBy(status: number, error: string, title: string) {
  service.refusal = { status, error };
  render(<Console serviceURL="https://service.example" copilot={copilot} />);
  return screen.findByRole("region", { name: title });
}

async function copies(command: string): Promise<void> {
  const writeText = vi.fn(async () => undefined);
  Object.assign(navigator, { clipboard: { writeText } });
  expect(screen.getByText((_, element) => element?.tagName === "CODE" && element.textContent === command)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: `Copy ${command}` }));
  await screen.findByText("Copied");
  expect(writeText).toHaveBeenCalledWith(command);
}

describe("the Console when the service blocks the Member", () => {
  it("shows the approve-member command for a Member who waits for approval, without the workspace or the Copilot", async () => {
    const state = await blockedBy(
      403,
      "memberPendingApproval",
      "Your access waits for approval",
    );
    expect(state.textContent).toMatch(
      /holds this Organization's enrollment key approves/,
    );
    await copies("npx @usewisp/embed-server approve-member user_Member");
    expect(screen.queryByRole("button", { name: "New Assistant" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Ask the Copilot" }),
    ).toBeNull();
  });

  it("asks to wait while Wisp has not approved the Organization", async () => {
    const state = await blockedBy(
      403,
      "organizationPendingApproval",
      "Wisp has not approved this Organization yet",
    );
    expect(state.textContent).toMatch(/You have nothing to do/);
    expect(screen.queryByRole("button", { name: /^Copy/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Ask the Copilot" }),
    ).toBeNull();
  });

  it("shows the link-console command when no Organization uses the Clerk Organization", async () => {
    const state = await blockedBy(
      403,
      "clerkOrganizationNotLinked",
      "Link this Organization",
    );
    expect(state.textContent).toMatch(
      /machine that holds the Organization's enrollment key/,
    );
    expect(state.textContent).toMatch(/approves you as its first Member/);
    await copies(
      "npx @usewisp/embed-server link-console org_A --member user_Member",
    );
    expect(
      screen.queryByRole("button", { name: "Ask the Copilot" }),
    ).toBeNull();
  });

  it("lets a Member with no Wisp Organization yet create one from the link screen, and come back", async () => {
    await blockedBy(403, "clerkOrganizationNotLinked", "Link this Organization");
    fireEvent.click(screen.getByRole("button", { name: "Create a Wisp Organization" }));
    expect(await screen.findByRole("form", { name: "Create an Organization" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Link this Organization" })).toBeNull();
  });

  it("opens the workspace again when Check again finds access", async () => {
    await blockedBy(
      403,
      "memberPendingApproval",
      "Your access waits for approval",
    );
    service.refusal = undefined;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("No Assistants yet.")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Ask the Copilot" }),
    ).toBeTruthy();
  });

  it("keeps the workspace for another refusal, also a 401", async () => {
    service.refusal = { status: 403, error: "forbidden" };
    const view = render(<Console serviceURL="https://service.example" />);
    expect(
      await screen.findByText("Your sign-in cannot do this."),
    ).toBeTruthy();
    view.unmount();
    service.refusal = { status: 401, error: "unauthenticated" };
    render(<Console serviceURL="https://service.example" />);
    expect(
      (await screen.findAllByText(/could not be verified for this Organization/)).length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByRole("heading", { name: "Link this Organization" }),
    ).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Your access waits for approval" }),
    ).toBeNull();
  });
});

describe("the onboarding entries in the Console", () => {
  it("links the Clerk Organization in the browser, then opens the workspace", async () => {
    const inner = answering(204);
    service.refusal = { status: 403, error: "clerkOrganizationNotLinked" };
    render(<Console serviceURL={serviceURL} fetch={sealedFetch(inner)} />);
    await screen.findByRole("region", { name: "Link this Organization" });
    fireEvent.click(screen.getByRole("button", { name: "Link in the browser" }));
    const panel = within(
      screen.getByRole("generic", { name: "Link in the browser" }),
    );
    await fillSigner(panel, "Enrollment key file", cliKeyFile().file, wispOrganizationID);
    service.refusal = undefined;
    fireEvent.click(panel.getByRole("button", { name: "Link and approve me" }));
    expect(await screen.findByText("No Assistants yet.")).toBeTruthy();
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it("offers to create an Organization when no Clerk Organization is open", async () => {
    clerk.organizationID = undefined;
    render(<Console serviceURL={serviceURL} />);
    fireEvent.click(screen.getByRole("button", { name: "Create an Organization" }));
    expect(screen.getByRole("form", { name: "Create an Organization" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("heading", { name: "Choose an Organization" })).toBeTruthy();
  });

  it("opens the Enrollment key page from the sidebar, and the Member approval on the Members page", async () => {
    render(<Console serviceURL={serviceURL} />);
    fireEvent.click(await screen.findByRole("button", { name: "Enrollment key" }));
    expect(window.location.pathname).toBe("/enrollment-key");
    expect(await screen.findByRole("region", { name: "Set the recovery key" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Replace the enrollment key" })).toBeTruthy();
    expect((await screen.findAllByText("Acme Wisp")).length).toBe(2);
    expect(screen.queryByRole("textbox", { name: "Wisp Organization ID" })).toBeNull();
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "Console" })).getByRole(
        "button",
        { name: "Members" },
      ),
    );
    fireEvent.click(
      within(
        await screen.findByRole("navigation", { name: "Organization" }),
      ).getByRole("button", { name: "Members" }),
    );
    expect(
      await screen.findByRole("button", { name: "Approve or remove Members in the browser" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Approve or remove Members in the browser" }),
    );
    expect(await screen.findByText("Acme Wisp")).toBeTruthy();
  });
});
