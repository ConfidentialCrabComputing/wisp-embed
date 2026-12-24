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
import { organizationRequestSchema } from "@usewisp/embed-protocol/onboarding";
import { maxEnrollmentNameLength } from "@usewisp/embed-protocol/enrollment";
import {
  answering,
  jsonAnswer,
  sentBodies,
  serviceURL,
  wispOrganizationID,
} from "./signedFakes.js";
import { sealedFetch } from "../../sdk/tests/helpers/sealedFetch.js";

const clerk = vi.hoisted(() => ({
  organizationID: "org_A" as string | undefined,
  userID: "user_Member" as string | null,
  made: [] as string[],
  failMaking: 0,
}));

const service = vi.hoisted(() => ({
  refusal: undefined as { status: number; error: string } | undefined,
  paths: [] as string[],
}));

vi.mock("../src/selfService.js", async (original) => ({ ...(await original<object>()), useSelfServiceOffer: () => ({ isReading: false }) }));

vi.mock("@clerk/react", () => ({
  Show: ({ when, children }: { when: string; children: ReactNode }) =>
    (when === "signed-in" && <>{children}</>) || null,
  SignIn: () => null,
  OrganizationSwitcher: () => null,
  useAuth: () => ({
    isLoaded: true,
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
    memberships: {
      data: [
        {
          id: "m1",
          role: "org:member",
          createdAt: new Date(0),
          publicUserData: { userId: "user_Bob", firstName: "Bob" },
        },
      ],
      hasNextPage: false,
    },
    invitations: { data: [] },
  }),
  useOrganizationList: () => ({
    userMemberships: { data: [] },
    userInvitations: { data: [] },
    createOrganization: async ({ name }: { name: string }) => {
      if (clerk.failMaking > 0) {
        clerk.failMaking -= 1;
        throw new Error("offline");
      }
      clerk.made.push(name);
      return { id: `org_New${clerk.made.length}` };
    },
    setActive: async ({ organization }: { organization: string }) => {
      clerk.organizationID = organization;
    },
  }),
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

const copilot = { assistantID: "a1" };

beforeEach(() => {
  window.history.replaceState(null, "", "/assistants");
  clerk.organizationID = "org_A";
  clerk.userID = "user_Member";
  clerk.made.length = 0;
  clerk.failMaking = 0;
  service.refusal = undefined;
  service.paths.length = 0;
});

afterEach(() => {
  cleanup();
});

async function blockedBy(
  status: number,
  error: string,
  title: string | RegExp,
) {
  service.refusal = { status, error };
  render(<Console serviceURL="https://service.example" copilot={copilot} />);
  return screen.findByRole("region", { name: title });
}

function noCommand(): void {
  expect(window.document.body.textContent).not.toMatch(
    /npx|embed-server|terminal/,
  );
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
    expect(
      screen.getByRole("button", {
        name: "I hold the enrollment key or a passkey",
      }),
    ).toBeTruthy();
    noCommand();
    expect(screen.queryByRole("button", { name: "New Assistant" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Ask the Copilot" }),
    ).toBeNull();
  });

  it("asks to wait while Wisp has not approved the Organization", async () => {
    const state = await blockedBy(
      403,
      "organizationPendingApproval",
      /^Set up Wisp for/,
    );
    expect(
      within(state).getByRole("heading", { name: "Wisp approves it" }),
    ).toBeTruthy();
    expect(state.textContent).toMatch(/You have nothing else to do/);
    expect(screen.queryByRole("button", { name: /^Copy/ })).toBeNull();
    noCommand();
    expect(
      screen.queryByRole("button", { name: "Ask the Copilot" }),
    ).toBeNull();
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
    expect(
      screen.getByRole("button", { name: "Continue setup" }).className,
    ).toBe("cta-button");
    expect(state.textContent).toMatch(/Already set up Wisp with the CLI\?/);
    expect(state.textContent).not.toMatch(/Clerk/);
    noCommand();
    expect(
      screen.queryByRole("button", { name: "Ask the Copilot" }),
    ).toBeNull();
  });

  it("lets a Member with no Wisp Organization yet create one from the link screen, and come back", async () => {
    await blockedBy(403, "clerkOrganizationNotLinked", /^Set up Wisp for/);
    fireEvent.click(
      screen.getByRole("button", { name: "Continue setup" }),
    );
    expect(
      await screen.findByRole("region", { name: "Save your keys" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("form", { name: "Create an Organization" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Link it" })).toBeNull();
  });

  async function createFromSetup(linkStatus: number) {
    captureDownloads();
    const inner = vi.fn<typeof fetch>(async (url) => {
      if (new URL(String(url)).pathname === "/v1/console-links") {
        if (linkStatus === 204) {
          return jsonAnswer(204);
        }
        return jsonAnswer(linkStatus, { error: "unauthenticated" });
      }
      return jsonAnswer(201, {
        organizationID: wispOrganizationID,
        keyID: "k".repeat(22),
      });
    });
    service.refusal = { status: 403, error: "clerkOrganizationNotLinked" };
    render(<Console serviceURL={serviceURL} fetch={sealedFetch(inner)} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Continue setup" }),
    );
    const step = within(
      await screen.findByRole("region", { name: "Save your keys" }),
    );
    await downloadAll(step, ["enrollment-key.pem", "recovery-key.pem"]);
    fireEvent.click(step.getByLabelText("I saved both files"));
    fireEvent.click(step.getByRole("button", { name: "Send the request" }));
    fireEvent.click(await screen.findByRole("button", { name: "Skip" }));
    const result = within(
      await screen.findByRole("region", { name: "Organization requested" }),
    );
    fireEvent.click(result.getByRole("button", { name: "Click to reveal" }));
    fireEvent.click(result.getByRole("button", { name: "Continue" }));
    return sentBodies(inner);
  }

  it("names the Organization after Clerk and links it with the key it just made", async () => {
    const [request, link] = await createFromSetup(204);
    expect(organizationRequestSchema.parse(request).name).toBe("Acme");
    expect(link).toMatchObject({
      organizationID: wispOrganizationID,
      clerkOrganizationID: "org_A",
    });
    expect(
      await screen.findByRole("heading", { name: "Linked to Acme" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("generic", { name: "Link in the browser" }),
    ).toBeNull();
  });

  it("leaves a failed link to the Member, with the Organization ID fixed", async () => {
    await createFromSetup(401);
    const panel = within(
      await screen.findByRole("generic", { name: "Link in the browser" }),
    );
    expect(panel.queryByLabelText("Wisp Organization ID")).toBeNull();
    expect(screen.getByRole("heading", { name: "Acme created" })).toBeTruthy();
    expect(panel.queryByRole("radio", { name: "A passkey" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Link it" })).toBeNull();
  });

  it("opens the workspace again when Check again finds access", async () => {
    await blockedBy(
      403,
      "memberPendingApproval",
      "Your access waits for approval",
    );
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(screen.queryByRole("navigation", { name: "Console" })).toBeNull();
    expect(screen.getByText("Your access waits for approval")).toBeTruthy();
    service.refusal = undefined;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(screen.queryByRole("navigation", { name: "Console" })).toBeNull();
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
      (
        await screen.findAllByText(
          /could not be verified for this Organization/,
        )
      ).length,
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
    fireEvent.click(
      screen.getByRole("button", { name: "Link and approve me" }),
    );
    expect(await screen.findByText("No Assistants yet.")).toBeTruthy();
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it("offers to create an Organization when no Clerk Organization is open", async () => {
    clerk.organizationID = undefined;
    render(<Console serviceURL={serviceURL} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Create an Organization" }),
    );
    expect(
      screen.getByRole("form", { name: "Create an Organization" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(
      screen.getByRole("heading", { name: "Choose an Organization" }),
    ).toBeTruthy();
    expect(clerk.made).toEqual([]);
  });

  async function createWithNoOrganizationOpen(inner: typeof fetch) {
    captureDownloads();
    clerk.organizationID = undefined;
    service.refusal = { status: 403, error: "organizationPendingApproval" };
    render(<Console serviceURL={serviceURL} fetch={sealedFetch(inner)} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Create an Organization" }),
    );
    fireEvent.change(screen.getByLabelText(/Organization name/), {
      target: { value: "Acme" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Generate keys" }));
    const step = within(
      await screen.findByRole("region", { name: "Save your keys" }),
    );
    await downloadAll(step, ["enrollment-key.pem", "recovery-key.pem"]);
    fireEvent.click(step.getByLabelText("I saved both files"));
    return step;
  }

  function wispAnswers() {
    return vi.fn<typeof fetch>(async (url) => {
      if (new URL(String(url)).pathname === "/v1/console-links") {
        return jsonAnswer(204);
      }
      return jsonAnswer(201, {
        organizationID: wispOrganizationID,
        keyID: "k".repeat(22),
      });
    });
  }

  it("makes one Organization from the name: the Clerk Organization, the request, the link, then opens it", async () => {
    const inner = wispAnswers();
    const step = await createWithNoOrganizationOpen(inner);
    fireEvent.click(step.getByRole("button", { name: "Send the request" }));
    fireEvent.click(await screen.findByRole("button", { name: "Skip" }));
    const result = within(
      await screen.findByRole("region", { name: "Organization requested" }),
    );
    expect(clerk.organizationID).toBeUndefined();
    fireEvent.click(result.getByRole("button", { name: "Click to reveal" }));
    fireEvent.click(result.getByRole("button", { name: "Continue" }));
    expect(clerk.made).toEqual(["Acme"]);
    const [request, link] = sentBodies(inner);
    expect(organizationRequestSchema.parse(request).name).toBe("Acme");
    expect(link).toMatchObject({
      organizationID: wispOrganizationID,
      clerkOrganizationID: "org_New1",
      memberUserID: "user_Member",
    });
    expect(
      await screen.findByRole("heading", { name: "Linked to Acme" }),
    ).toBeTruthy();
    expect(screen.getByText(wispOrganizationID)).toBeTruthy();
  });

  it("sends nothing to Wisp when the Clerk Organization cannot be made, and makes it once on Try again", async () => {
    const inner = wispAnswers();
    clerk.failMaking = 1;
    const step = await createWithNoOrganizationOpen(inner);
    fireEvent.click(step.getByRole("button", { name: "Send the request" }));
    expect(
      await step.findByText(/The Organization could not be created/),
    ).toBeTruthy();
    expect(inner).not.toHaveBeenCalled();
    fireEvent.click(step.getByRole("button", { name: "Try again" }));
    await screen.findByRole("button", { name: "Skip" });
    expect(clerk.made).toEqual(["Acme"]);
    expect(sentBodies(inner)).toHaveLength(2);
  });

  function wispFailsOnce() {
    const answers = wispAnswers();
    let failed = false;
    return vi.fn<typeof fetch>(async (url, init) => {
      if (!failed) {
        failed = true;
        return jsonAnswer(503, { error: "unavailable" });
      }
      return answers(url, init);
    });
  }

  it("keeps the Clerk Organization it made when the request fails, and makes no second one on Try again", async () => {
    const inner = wispFailsOnce();
    const step = await createWithNoOrganizationOpen(inner);
    fireEvent.click(step.getByRole("button", { name: "Send the request" }));
    await step.findByRole("alert");
    fireEvent.click(step.getByRole("button", { name: "Try again" }));
    await screen.findByRole("button", { name: "Skip" });
    expect(clerk.made).toEqual(["Acme"]);
    expect(sentBodies(inner)[2]).toMatchObject({
      clerkOrganizationID: "org_New1",
    });
  });

  it("opens the Clerk Organization it made when the person goes Back after a failed request", async () => {
    const inner = wispFailsOnce();
    const step = await createWithNoOrganizationOpen(inner);
    fireEvent.click(step.getByRole("button", { name: "Send the request" }));
    await step.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(clerk.organizationID).toBe("org_New1"));
    expect(clerk.made).toEqual(["Acme"]);
  });

  it("caps the Organization name at the length Wisp accepts", () => {
    clerk.organizationID = undefined;
    render(<Console serviceURL={serviceURL} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Create an Organization" }),
    );
    expect(
      screen.getByLabelText(/Organization name/).getAttribute("maxlength"),
    ).toBe(String(maxEnrollmentNameLength));
  });

  it("links an Organization set up with the CLI: names it, then asks for the Wisp Organization ID", async () => {
    clerk.organizationID = undefined;
    service.refusal = { status: 403, error: "clerkOrganizationNotLinked" };
    render(<Console serviceURL={serviceURL} />);
    fireEvent.click(screen.getByRole("button", { name: "Link it" }));
    const form = within(
      screen.getByRole("form", { name: "Name your Organization" }),
    );
    fireEvent.click(form.getByRole("button", { name: "Continue" }));
    expect(
      await form.findByText("Write the name of your company or product."),
    ).toBeTruthy();
    fireEvent.change(form.getByLabelText(/Organization name/), {
      target: { value: "Acme Labs" },
    });
    fireEvent.click(form.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByLabelText("Wisp Organization ID"),
    ).toBeTruthy();
    expect(clerk.made).toEqual(["Acme Labs"]);
    expect(clerk.organizationID).toBe("org_New1");
  });

  it("opens the Enrollment key page from the sidebar, and the Member approval on the Members page", async () => {
    render(<Console serviceURL={serviceURL} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Enrollment key" }),
    );
    expect(window.location.pathname).toBe("/enrollment-key");
    fireEvent.click(await screen.findByRole("button", { name: "Set up" }));
    await waitFor(() =>
      expect(screen.getAllByText("Acme Wisp")).toHaveLength(1),
    );
    expect(
      screen.queryByRole("textbox", { name: "Wisp Organization ID" }),
    ).toBeNull();
    fireEvent.keyDown(
      screen.getByRole("dialog", { name: "Set the recovery key" }),
      { key: "Escape" },
    );
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    expect(
      screen.getByRole("region", { name: "Replace the enrollment key" }),
    ).toBeTruthy();
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "Console" })).getByRole(
        "button",
        { name: "Members" },
      ),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Actions for Bob" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Approve access" }));
    const dialog = within(screen.getByRole("dialog", { name: "Approve Bob" }));
    expect(await dialog.findByText("Acme Wisp")).toBeTruthy();
  });
});
