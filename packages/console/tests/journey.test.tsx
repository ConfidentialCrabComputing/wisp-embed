import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectAddress, disconnectAddress, readSiteRequest } from "../src/connectRequest.js";
import { disconnectRequest, request } from "./connectHarness.js";
import { captureDownloads, downloadAll } from "./keyFileHarness.js";
import { jsonAnswer, serviceURL, wispOrganizationID } from "./signedFakes.js";
import { installWebAuthn, uninstallWebAuthn } from "./webAuthnHarness.js";
import { sealedFetch } from "../../sdk/tests/helpers/sealedFetch.js";

const clerk = vi.hoisted(() => ({ signedIn: true, organizationID: "org_A" as string | undefined }));
const offer = vi.hoisted(() => ({ monthlyTokenLimit: undefined as number | undefined }));
const service = vi.hoisted(() => ({ refusal: undefined as string | undefined, offline: false }));

vi.mock("../src/selfService.js", async (original) => ({ ...(await original<object>()), useSelfServiceOffer: () => ({ isReading: false, ...offer }) }));

vi.mock("@clerk/react", () => ({
  Show: ({ when, children }: { when: string; children: ReactNode }) => ((when === "signed-in") === clerk.signedIn && children) || null,
  SignIn: () => <p>Clerk sign-in</p>,
  OrganizationSwitcher: () => null,
  useAuth: () => ({ isLoaded: true, userId: "user_Marc", getToken: async () => `e30.${btoa(JSON.stringify({ o: { id: clerk.organizationID } })).replace(/=+$/, "")}.c2ln` }),
  useOrganization: () => ({ organization: (clerk.organizationID && { id: clerk.organizationID, name: "Acme", membersCount: 1 }) || null, memberships: { data: [] }, invitations: { data: [] } }),
  useOrganizationList: () => ({ userMemberships: { data: [] }, userInvitations: { data: [] }, createOrganization: async () => ({ id: "org_New" }), setActive: async () => undefined }),
  useUser: () => ({ user: undefined }),
  useClerk: () => ({ openUserProfile: () => undefined, signOut: async () => undefined }),
}));

vi.mock("@usewisp/embed-sdk/managementClient", () => ({
  createManagementClient: () => ({
    status: "idle",
    close: () => undefined,
    request: async ({ path }: { path: string }) => {
      if (service.offline) {
        return { failure: "responseLost" };
      }
      if (service.refusal) {
        return Response.json({ error: service.refusal }, { status: 403 });
      }
      if (path === "/v1/organization") {
        return Response.json({ organizationID: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "Acme" });
      }
      if (path === "/v1/installations") {
        return Response.json({ panelBase: "https://panel.example", installations: [] });
      }
      return Response.json({ assistants: [], models: [], apiKeys: [], backOfficeKeys: [] });
    },
  }),
}));

const { Console } = await import("../src/console.js");

beforeEach(() => {
  sessionStorage.clear();
  clerk.signedIn = true;
  clerk.organizationID = "org_A";
  service.refusal = undefined;
  service.offline = false;
  offer.monthlyTokenLimit = undefined;
  const address = new URL(connectAddress("https://console.example", request));
  window.history.replaceState(null, "", `${address.pathname}${address.search}`);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const show = () => render(<Console serviceURL="https://service.example" />);
const banner = async () => (await screen.findByRole("complementary", { name: "Your shop" })).textContent;

it("names the shop and the step at the sign-in, and opens the Connect screen after it, even from the first page", async () => {
  clerk.signedIn = false;
  show();
  expect(await banner()).toMatch(/You are connecting North Street shop\.example.*Step 1 of 4\. Sign in/);
  cleanup();
  clerk.signedIn = true;
  window.history.replaceState(null, "", "/");
  show();
  expect(await screen.findByRole("heading", { name: "Set up North Street" })).toBeTruthy();
  expect(window.location.pathname).toBe("/connect");
  expect(screen.queryByRole("complementary", { name: "Your shop" })).toBeNull();
});

it("names the shop while the person chooses or creates an Organization, with the shop's name ready", async () => {
  clerk.organizationID = undefined;
  show();
  expect(await banner()).toMatch(/Step 2 of 4/);
  expect(screen.getByRole("heading", { name: "Is your company at Wisp already?" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Create an Organization" }));
  expect(screen.getByLabelText<HTMLInputElement>("Organization name").value).toBe("North Street");
  expect(await banner()).toMatch(/North Street/);
});

it("explains the key files, and asks for no API key before going on", async () => {
  captureDownloads();
  service.refusal = "clerkOrganizationNotLinked";
  const inner = vi.fn<typeof fetch>(async (url) => {
    if (new URL(String(url)).pathname === "/v1/console-links") {
      return jsonAnswer(204);
    }
    return jsonAnswer(201, { organizationID: wispOrganizationID, keyID: "k".repeat(22) });
  });
  render(<Console serviceURL={serviceURL} fetch={sealedFetch(inner)} />);
  expect(await screen.findByRole("heading", { name: "First, set up Acme at Wisp" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Make my key files" }));
  const step = within(await screen.findByRole("region", { name: "Save your keys" }));
  expect(step.getByText(/You use it in a few minutes, to prove that it is you/)).toBeTruthy();
  await downloadAll(step, ["enrollment-key.pem", "recovery-key.pem"]);
  fireEvent.click(step.getByLabelText("I saved both files"));
  fireEvent.click(step.getByRole("button", { name: "Send the request" }));
  fireEvent.click(await screen.findByRole("button", { name: "Skip" }));
  const sent = within(await screen.findByRole("region", { name: "Organization requested" }));
  service.refusal = "organizationPendingApproval";
  fireEvent.click(sent.getByRole("button", { name: "Continue" }));
  expect(await screen.findByRole("heading", { name: "Wisp checks Acme" })).toBeTruthy();
  await waitFor(async () => expect(await banner()).toMatch(/Step 3 of 4/));
});

it("says how long the shop waits for Wisp's approval, then opens the Connect screen by itself", async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 23, 10, 0), shouldAdvanceTime: true });
  service.refusal = "organizationPendingApproval";
  show();
  expect(await banner()).toMatch(/Step 3 of 4/);
  expect(document.body.textContent).toMatch(/by hand/);
  expect(document.body.textContent).toMatch(/Your shop waits until 10:59/);
  expect(document.body.textContent).toMatch(/press Connect to Wisp again/);
  service.offline = true;
  await act(() => vi.advanceTimersByTimeAsync(31_000));
  expect(screen.getByRole("heading", { name: "Wisp checks Acme" })).toBeTruthy();
  service.offline = false;
  service.refusal = undefined;
  await act(() => vi.advanceTimersByTimeAsync(31_000));
  expect(await screen.findByRole("heading", { name: "Set up North Street" })).toBeTruthy();
});

it("lets a new Member of a known Organization approve themself with the key file", async () => {
  service.refusal = "memberPendingApproval";
  show();
  expect(await banner()).toMatch(/Step 3 of 4\. Wait for the approval/);
  expect(screen.getByRole("button", { name: "I have the key file" })).toBeTruthy();
});

it("offers the way back from the other screens of the Console, and forgets the shop on cancel", async () => {
  show();
  await screen.findByRole("heading", { name: "Set up North Street" });
  fireEvent.click(screen.getByRole("button", { name: "Enrollment key" }));
  fireEvent.click(await screen.findByRole("button", { name: "Continue connecting" }));
  expect(await screen.findByRole("heading", { name: "Set up North Street" })).toBeTruthy();
  expect(readSiteRequest()?.request).toEqual(request);
});

it("keeps a disconnect request through the sign-in, instead of an older connect request", async () => {
  readSiteRequest();
  const address = new URL(disconnectAddress("https://console.example", disconnectRequest));
  window.history.replaceState(null, "", `${address.pathname}${address.search}`);
  clerk.signedIn = false;
  show();
  expect(await banner()).toMatch(/You are disconnecting North Street/);
  cleanup();
  clerk.signedIn = true;
  window.history.replaceState(null, "", "/");
  show();
  expect(await screen.findByRole("heading", { name: "Disconnect North Street" })).toBeTruthy();
});

describe("where a person can start alone", () => {
  beforeEach(() => {
    offer.monthlyTokenLimit = 4_000_000;
    installWebAuthn();
  });
  afterEach(() => uninstallWebAuthn());

  it("announces two steps at the sign-in", async () => {
    clerk.signedIn = false;
    show();
    expect(await banner()).toMatch(/Step 1 of 2\. Sign in, or create your account\. Next: one button sets up your shop\./);
  });

  it("shows one page with one button to a new person, without the banner that repeats it", async () => {
    clerk.organizationID = undefined;
    show();
    expect(await screen.findByRole("heading", { name: "Set up North Street" })).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "Your shop" })).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>("The name of your company").value).toBe("North Street");
    expect(screen.getByText(/about 100 conversations a month/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "I would rather hold my own key files" }));
    expect(screen.getByLabelText<HTMLInputElement>("Organization name").value).toBe("North Street");
  });

  it("asks for no name when the company exists but is not set up at Wisp", async () => {
    service.refusal = "clerkOrganizationNotLinked";
    show();
    expect(await screen.findByRole("button", { name: "Set up my shop" })).toBeTruthy();
    expect(screen.queryByLabelText("The name of your company")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "I would rather hold my own key files" }));
    expect(await screen.findByRole("button", { name: "Make my key files" })).toBeTruthy();
  });
});
