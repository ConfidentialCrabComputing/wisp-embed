import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  captureDownloads,
  cliKeyFile,
  downloadAll,
  chooseKeyFile,
} from "./keyFileHarness.js";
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
  useOrganizationList: () => ({ userMemberships: { data: [] }, userInvitations: { data: [] } }),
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

async function blockedBy(status: number, error: string, title: string | RegExp) {
  service.refusal = { status, error };
  render(<Console serviceURL="https://service.example" copilot={copilot} />);
  return screen.findByRole("region", { name: title });
}

function noCommand(): void {
  expect(window.document.body.textContent).not.toMatch(/npx|embed-server|terminal/);
}

describe("the Console when the service blocks the Member", () => {
  it("asks a Member who waits for approval to ask the key holder, with no command, without the workspace or the Copilot", async () => {
    const state = await blockedBy(
      403,
      "memberPendingApproval",
      "Your access waits for approval",
    );
    expect(state.textContent).toMatch(
      /holds this Organization's enrollment key, or one of\s+its passkeys, approves/,
    );
    expect(state.textContent).toMatch(/approve you in the Members screen/);
    expect(screen.getByRole("button", { name: "I hold the enrollment key or a passkey" })).toBeTruthy();
    noCommand();
    expect(screen.queryByRole("button", { name: "New Assistant" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Ask the Copilot" }),
    ).toBeNull();
  });

  it("asks to wait while Wisp has not approved the Organization", async () => {
    const state = await blockedBy(403, "organizationPendingApproval", /^Set up Wisp for/);
    expect(within(state).getByRole("heading", { name: "Wisp approves it" })).toBeTruthy();
    expect(state.textContent).toMatch(/You have nothing else to do/);
    expect(screen.queryByRole("button", { name: /^Copy/ })).toBeNull();
    noCommand();
    expect(screen.queryByRole("button", { name: "Ask the Copilot" })).toBeNull();
  });

  it("checks the approval again when the person comes back to the page", async () => {
    await blockedBy(403, "organizationPendingApproval", /^Set up Wisp for/);
    service.refusal = undefined;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(await screen.findByText("No Assistants yet.")).toBeTruthy();
  });

  it("offers the link in the browser, with no command, when no Organization uses the Clerk Organization", async () => {
    const state = await blockedBy(
      403,
      "clerkOrganizationNotLinked",
      /^Set up Wisp for/,
    );
    expect(state.textContent).toMatch(/one of its passkeys or its enrollment\s+key file/);
    expect(
      screen.getByRole("button", { name: "Create a Wisp Organization" }).className,
    ).toBe("cta-button");
    expect(state.textContent).toMatch(/approves you as its first Member/);
    noCommand();
    expect(
      screen.queryByRole("button", { name: "Ask the Copilot" }),
    ).toBeNull();
  });

  it("lets a Member with no Wisp Organization yet create one from the link screen, and come back", async () => {
    await blockedBy(403, "clerkOrganizationNotLinked", /^Set up Wisp for/);
    fireEvent.click(screen.getByRole("button", { name: "Create a Wisp Organization" }));
    expect(await screen.findByRole("form", { name: "Create an Organization" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Link it" })).toBeNull();
  });

  it("prefills Link in the browser with the Organization just created", async () => {
    captureDownloads();
    const inner = answering(201, {
      organizationID: wispOrganizationID,
      keyID: "k".repeat(22),
    });
    service.refusal = { status: 403, error: "clerkOrganizationNotLinked" };
    render(<Console serviceURL={serviceURL} fetch={sealedFetch(inner)} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Create a Wisp Organization" }),
    );
    const form = screen.getByRole("form", { name: "Create an Organization" });
    fireEvent.change(within(form).getByLabelText(/Organization name/), {
      target: { value: "Acme" },
    });
    fireEvent.submit(form);
    const step = within(await screen.findByRole("region", { name: "Save your keys" }));
    await downloadAll(step, ["enrollment-key.pem", "recovery-key.pem"]);
    fireEvent.click(step.getByLabelText("I saved both files"));
    fireEvent.click(step.getByRole("button", { name: "Send the request" }));
    const result = within(
      await screen.findByRole("region", { name: "Organization requested" }),
    );
    fireEvent.click(result.getByRole("button", { name: "Click to reveal" }));
    fireEvent.click(result.getByRole("button", { name: "Continue to the link" }));
    const panel = within(
      await screen.findByRole("generic", { name: "Link in the browser" }),
    );
    const field = panel.getByRole("textbox", { name: "Wisp Organization ID" });
    expect(field).toHaveProperty("value", wispOrganizationID);
    expect(field).toHaveProperty("readOnly", false);
    expect(screen.getByRole("heading", { name: "Acme created" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: /^Link it to/ })).toBeTruthy();
    expect(panel.queryByRole("radio", { name: "A passkey" })).toBeNull();
    expect(panel.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Link it" })).toBeNull();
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
      screen.queryByRole("heading", { name: /^Set up Wisp for/ }),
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
    await screen.findByRole("region", { name: /^Set up Wisp for/ });
    fireEvent.click(screen.getByRole("button", { name: "Link it" }));
    fireEvent.change(screen.getByLabelText("Wisp Organization ID"), {
      target: { value: wispOrganizationID },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await chooseKeyFile(screen, "Enrollment key file", cliKeyFile().file);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    service.refusal = undefined;
    fireEvent.click(screen.getByRole("button", { name: "Link and approve me" }));
    expect(await screen.findByText("No Assistants yet.")).toBeTruthy();
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it("offers to create an Organization when no Clerk Organization is open", async () => {
    clerk.organizationID = undefined;
    render(<Console serviceURL={serviceURL} />);
    fireEvent.click(screen.getByRole("button", { name: "Create an Organization" }));
    expect(screen.getByRole("form", { name: "Create an Organization" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { name: "Choose an Organization" })).toBeTruthy();
  });

  it("opens the Enrollment key page from the sidebar, and the Member approval on the Members page", async () => {
    render(<Console serviceURL={serviceURL} />);
    fireEvent.click(await screen.findByRole("button", { name: "Enrollment key" }));
    expect(window.location.pathname).toBe("/enrollment-key");
    expect(await screen.findByRole("region", { name: "Set the recovery key" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    expect(screen.getByRole("region", { name: "Replace the enrollment key" })).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText("Acme Wisp")).toHaveLength(2));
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
