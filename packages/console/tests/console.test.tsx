import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const clerk = vi.hoisted(() => {
  const memberToken = (claims: Record<string, unknown>) =>
    `e30.${btoa(JSON.stringify(claims)).replace(/=+$/, "")}.c2ln`;
  const tokenForRequest = async (options: { template: string; organizationId?: string }) =>
    memberToken({ o: { id: options.organizationId } }) as string | null;
  return {
    memberToken,
    tokenForRequest,
    signedIn: true,
    organizationID: "org_A" as string | undefined,
    getToken: tokenForRequest,
  };
});

const management = vi.hoisted(() => ({
  created: [] as {
    serviceURL: string;
    verification: string | undefined;
    closed: boolean;
    getCredential: () => Promise<string>;
  }[],
}));

vi.mock("@clerk/react", () => ({
  Show: ({ when, children }: { when: string; children: ReactNode }) =>
    (clerk.signedIn === (when === "signed-in") && <>{children}</>) || null,
  SignIn: () => <div>Clerk sign-in</div>,
  OrganizationSwitcher: (props: { hidePersonal?: boolean }) => (
    <div>Clerk switcher {String(props.hidePersonal)}</div>
  ),
  OrganizationProfile: () => <div>Clerk Organization profile</div>,
  UserButton: () => <div>Clerk user</div>,
  useAuth: () => ({ getToken: clerk.getToken }),
  useOrganization: () => ({
    organization:
      (clerk.organizationID && { id: clerk.organizationID }) || null,
  }),
}));

vi.mock("@wisp-embed/sdk/managementClient", () => ({
  createManagementClient: (options: {
    serviceURL: string;
    verification: string | undefined;
    getCredential: () => Promise<string>;
  }) => {
    const record = { ...options, closed: false };
    management.created.push(record);
    return {
      request: async (request: { method: string; path: string }) => {
        if (request.path === "/v1/models") {
          return Response.json({ models: [{ modelID: "m", label: "M", default: true, price: { usdPerMillionInputTokens: 1, usdPerMillionCachedInputTokens: 1, usdPerMillionOutputTokens: 1 }, regions: [] }] });
        }
        return Response.json({ assistants: [] });
      },
      status: "idle",
      close: () => {
        record.closed = true;
      },
    };
  },
}));

const { Console, memberTokenTemplate, verificationFor } =
  await import("../src/console.js");

beforeEach(() => {
  clerk.signedIn = true;
  clerk.organizationID = "org_A";
  clerk.getToken = clerk.tokenForRequest;
  management.created.length = 0;
});

afterEach(() => {
  cleanup();
});

describe("the Console shell", () => {
  it("shows only Clerk sign-in when signed out", () => {
    clerk.signedIn = false;
    render(<Console serviceURL="https://service.example" />);
    expect(screen.getByText("Clerk sign-in")).toBeTruthy();
    expect(screen.queryByText("Assistants")).toBeNull();
    expect(management.created).toEqual([]);
  });

  it("asks for an Organization, without a personal workspace, before opening one", () => {
    clerk.organizationID = undefined;
    render(<Console serviceURL="https://service.example" />);
    expect(
      screen.getByRole("heading", { name: "Choose an Organization" }),
    ).toBeTruthy();
    expect(screen.getAllByText("Clerk switcher true").length).toBeGreaterThan(
      0,
    );
    expect(management.created).toEqual([]);
  });

  it("requests the dedicated Clerk template for each credential and verifies attestation off localhost", async () => {
    const tokenA = clerk.memberToken({ o: { id: "org_A" } });
    const getToken = vi.fn(async () => tokenA);
    clerk.getToken = getToken;
    render(<Console serviceURL="https://service.example" />);
    await screen.findByText("No Assistants yet.");
    const [client] = management.created;
    expect(client?.verification).toBeUndefined();
    await expect(client?.getCredential()).resolves.toBe(tokenA);
    expect(getToken).toHaveBeenLastCalledWith({ template: memberTokenTemplate, organizationId: "org_A" });
    getToken.mockResolvedValueOnce(clerk.memberToken({ org_id: "org_A" }));
    await expect(client?.getCredential()).resolves.toBe(clerk.memberToken({ org_id: "org_A" }));
    getToken.mockResolvedValueOnce(null as unknown as string);
    await expect(client?.getCredential()).rejects.toThrow("Clerk returned no Console token");
  });

  it("refuses a Console token minted for another Organization, or without one, so nothing is sent", async () => {
    const getToken = vi.fn(async () => clerk.memberToken({ o: { id: "org_B" } }));
    clerk.getToken = getToken;
    render(<Console serviceURL="https://service.example" />);
    await screen.findByText("No Assistants yet.");
    const [client] = management.created;
    await expect(client?.getCredential()).rejects.toThrow("Clerk returned a Console token for another Organization");
    getToken.mockResolvedValueOnce(clerk.memberToken({ sub: "user_1" }));
    await expect(client?.getCredential()).rejects.toThrow("Clerk returned a Console token for another Organization");
    getToken.mockResolvedValueOnce("not-a-jwt");
    await expect(client?.getCredential()).rejects.toThrow("Clerk returned a Console token for another Organization");
  });

  it("discards the previous Organization's screens and client on switch and on sign-out", async () => {
    const view = render(<Console serviceURL="http://127.0.0.1:8787" />);
    await screen.findByText("No Assistants yet.");
    await waitFor(() => expect((screen.getByRole("button", { name: "New Assistant" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "New Assistant" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Unsaved draft" },
    });
    clerk.organizationID = "org_B";
    view.rerender(<Console serviceURL="http://127.0.0.1:8787" />);
    await screen.findByText("No Assistants yet.");
    expect(screen.queryByDisplayValue("Unsaved draft")).toBeNull();
    expect(management.created.map((client) => client.closed)).toEqual([
      true,
      false,
    ]);
    expect(management.created[1]?.verification).toBe("off");
    clerk.signedIn = false;
    await act(async () => {
      view.rerender(<Console serviceURL="http://127.0.0.1:8787" />);
    });
    expect(management.created.map((client) => client.closed)).toEqual([
      true,
      true,
    ]);
    expect(screen.getByText("Clerk sign-in")).toBeTruthy();
  });

  it("switches to Clerk's membership screen without losing a draft", async () => {
    render(<Console serviceURL="https://service.example" />);
    await screen.findByText("No Assistants yet.");
    await waitFor(() => expect((screen.getByRole("button", { name: "New Assistant" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "New Assistant" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Kept draft" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Members" }));
    expect(
      screen.getByText("Clerk Organization profile").closest("[hidden]"),
    ).toBeNull();
    expect(
      screen.getByDisplayValue("Kept draft").closest("[hidden]"),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Assistants" }));
    expect(
      screen.getByDisplayValue("Kept draft").closest("[hidden]"),
    ).toBeNull();
    expect(management.created).toHaveLength(1);
  });
});

describe("verificationFor", () => {
  it("disables attestation verification only for loopback service URLs", () => {
    expect(verificationFor("http://localhost:8787")).toBe("off");
    expect(verificationFor("http://127.0.0.1:8787")).toBe("off");
    expect(verificationFor("http://[::1]:8787")).toBe("off");
    expect(verificationFor("https://embed.wisp.example")).toBeUndefined();
    expect(verificationFor("https://localhost.evil.example")).toBeUndefined();
  });
});
