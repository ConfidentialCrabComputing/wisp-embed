import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const clerk = vi.hoisted(() => {
  const memberToken = (claims: Record<string, unknown>) =>
    `e30.${btoa(JSON.stringify(claims)).replace(/=+$/, "")}.c2ln`;
  const tokenForRequest = async (options: {
    template: string;
    organizationId?: string;
  }) => memberToken({ o: { id: options.organizationId } }) as string | null;
  return {
    memberToken,
    tokenForRequest,
    signedIn: true,
    organizationID: "org_A" as string | undefined,
    getToken: tokenForRequest,
  };
});

const management = vi.hoisted(() => ({
  linkedAssistants: false,
  created: [] as {
    serviceURL: string;
    verification: string | undefined;
    closed: boolean;
    organizationID: string | undefined;
    linked: boolean;
    paths: string[];
    getCredential: () => Promise<string>;
  }[],
}));

vi.mock("@clerk/react", () => ({
  Show: ({ when, children }: { when: string; children: ReactNode }) =>
    (clerk.signedIn === (when === "signed-in") && <>{children}</>) || null,
  SignIn: (props: { fallbackRedirectUrl?: string; withSignUp?: boolean }) => (
    <div>
      Clerk sign-in to {props.fallbackRedirectUrl}, sign-up{" "}
      {String(props.withSignUp)}
    </div>
  ),
  OrganizationSwitcher: (props: { hidePersonal?: boolean }) => (
    <div>Clerk switcher {String(props.hidePersonal)}</div>
  ),
  useAuth: () => ({ isLoaded: true, getToken: clerk.getToken }),
  useOrganization: () => ({
    organization:
      (clerk.organizationID && {
        id: clerk.organizationID,
        name: `Organization ${clerk.organizationID}`,
        membersCount: 1,
        pendingInvitationsCount: 0,
        maxAllowedMemberships: 5,
      }) ||
      null,
    memberships: { data: [], hasNextPage: false },
    invitations: { data: [] },
  }),
  useOrganizationList: () => ({
    userMemberships: { data: [] },
    userInvitations: { data: [] },
  }),
  useUser: () => ({ user: undefined }),
  useClerk: () => ({
    openUserProfile: () => undefined,
    signOut: async () => undefined,
  }),
}));

vi.mock("@usewisp/embed-sdk/managementClient", () => ({
  createManagementClient: (options: {
    serviceURL: string;
    verification: string | undefined;
    getCredential: () => Promise<string>;
  }) => {
    const record = {
      ...options,
      closed: false,
      organizationID: clerk.organizationID,
      linked: management.linkedAssistants,
      paths: [] as string[],
    };
    management.created.push(record);
    return {
      request: async (request: { method: string; path: string }) => {
        record.paths.push(request.path);
        if (request.path === "/v1/operator/organizations") {
          return Response.json({
            organizations: [
              {
                organizationID: "o1",
                name: "Northbook",
                monthlyTokenLimit: 5,
                clerkOrganizationID: null,
                createdAt: "2026-11-01T00:00:00.000Z",
              },
            ],
          });
        }
        if (request.path.startsWith("/v1/operator/usage")) {
          return Response.json({ month: "2026-11", rows: [] });
        }
        if (request.path === "/v1/api-keys") {
          return Response.json({ apiKeys: [] });
        }
        if (request.path === "/v1/back-office-keys") {
          return Response.json({ backOfficeKeys: [] });
        }
        if (request.path.startsWith("/v1/usage/report?")) {
          return Response.json({
            from: "2026-11-01",
            to: "2026-11-30",
            granularity: "day",
            organization: {
              inputTokens: 0,
              cachedInputTokens: 0,
              outputTokens: 0,
              dictatedSeconds: 0,
              records: 0,
              estimatedRecords: 0,
              unpricedRecords: 0,
              costUSD: 0,
            },
            rows: [],
          });
        }
        if (request.path === "/v1/usage") {
          return Response.json({
            month: "2026-11",
            organization: {
              monthlyTokenLimit: 10,
              usedTokens: 0,
              remainingTokens: 10,
            },
            assistants: [],
          });
        }
        if (request.path.endsWith("/knowledge-base")) {
          return Response.json({
            revision: 1,
            files: [
              {
                fileID: "f1",
                name: "guide.md",
                mediaType: "text/markdown",
                bytes: 10,
                state: "indexing",
                passageCount: 0,
                createdAt: "2026-11-01T00:00:00.000Z",
                updatedAt: "2026-11-01T00:00:00.000Z",
              },
            ],
          });
        }
        if (request.path === "/v1/models") {
          return Response.json({
            models: [
              {
                modelID: "m",
                label: "M",
                default: true,
                price: {
                  usdPerMillionInputTokens: 1,
                  usdPerMillionCachedInputTokens: 1,
                  usdPerMillionOutputTokens: 1,
                },
                regions: [],
              },
            ],
          });
        }
        if (!record.linked || record.organizationID !== "org_A") {
          return Response.json({ assistants: [] });
        }
        const { assistant } = await import("./fixtures.js");
        const linked = [
          assistant({ assistantID: "a1" }),
          assistant({ assistantID: "a/1" }),
        ];
        const single = linked.find(
          (entry) =>
            request.path ===
            `/v1/assistants/${encodeURIComponent(entry.assistantID)}`,
        );
        if (single) {
          return Response.json(single);
        }
        return Response.json({ assistants: linked });
      },
      status: "idle",
      close: () => {
        record.closed = true;
      },
    };
  },
}));

const { verificationFor } = await import("../src/serviceVerification.js");
const { Console, memberTokenTemplate } = await import(
  "../src/console.js"
);

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  clerk.signedIn = true;
  clerk.organizationID = "org_A";
  clerk.getToken = clerk.tokenForRequest;
  management.created.length = 0;
  management.linkedAssistants = false;
});

afterEach(() => {
  cleanup();
});

function consoleNav() {
  return within(screen.getByRole("navigation", { name: "Console" }));
}

function currentPage(label: string): string | null {
  return consoleNav()
    .getByRole("button", { name: label })
    .getAttribute("aria-current");
}

describe("the Console shell", () => {
  it("shows only Clerk sign-in when signed out", () => {
    clerk.signedIn = false;
    render(<Console serviceURL="https://service.example" />);
    expect(screen.getByText("Clerk sign-in to /, sign-up true")).toBeTruthy();
    expect(screen.queryByText("Assistants")).toBeNull();
    expect(management.created).toEqual([]);
  });

  it("shows one full-page splash with its steps, not the sidebar, while access is checked", () => {
    clerk.getToken = () => new Promise(() => undefined);
    render(<Console serviceURL="https://service.example" />);
    const splash = screen.getByRole("status", { name: "Loading the Console" });
    expect(splash.querySelector('[data-state="current"]')?.textContent).toBe(
      "Checking your access",
    );
    expect(screen.queryByRole("navigation", { name: "Console" })).toBeNull();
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
    expect(getToken).toHaveBeenLastCalledWith({
      template: memberTokenTemplate,
      organizationId: "org_A",
    });
    getToken.mockResolvedValueOnce(clerk.memberToken({ org_id: "org_A" }));
    await expect(client?.getCredential()).resolves.toBe(
      clerk.memberToken({ org_id: "org_A" }),
    );
    getToken.mockResolvedValueOnce(null as unknown as string);
    await expect(client?.getCredential()).rejects.toThrow(
      "Clerk returned no Console token",
    );
  });

  it("refuses a Console token minted for another Organization, or without one, so nothing is sent", async () => {
    const getToken = vi.fn(async () =>
      clerk.memberToken({ o: { id: "org_B" } }),
    );
    clerk.getToken = getToken;
    render(<Console serviceURL="https://service.example" />);
    await screen.findByText("No Assistants yet.");
    const [client] = management.created;
    await expect(client?.getCredential()).rejects.toThrow(
      "Clerk returned a Console token for another Organization",
    );
    getToken.mockResolvedValueOnce(clerk.memberToken({ sub: "user_1" }));
    await expect(client?.getCredential()).rejects.toThrow(
      "Clerk returned a Console token for another Organization",
    );
    getToken.mockResolvedValueOnce("not-a-jwt");
    await expect(client?.getCredential()).rejects.toThrow(
      "Clerk returned a Console token for another Organization",
    );
  });

  it("discards the previous Organization's screens and client on switch and on sign-out", async () => {
    const view = render(<Console serviceURL="http://127.0.0.1:8787" />);
    await screen.findByText("No Assistants yet.");
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "New Assistant",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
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
    expect(
      screen.getByText("Clerk sign-in to /assistants, sign-up true"),
    ).toBeTruthy();
  });

  it("lists the Assistants under the sidebar's Assistants item, opens the first, and folds the list away on another screen", async () => {
    management.linkedAssistants = true;
    render(<Console serviceURL="https://service.example" />);
    const list = await waitFor(() =>
      consoleNav().getByRole("list", { name: "Assistants" }),
    );
    await waitFor(() =>
      expect(
        within(list).getAllByRole("button")[0]?.getAttribute("aria-current"),
      ).toBe("true"),
    );
    expect(
      consoleNav().getByRole("button", { name: "New Assistant" }),
    ).toBeTruthy();
    fireEvent.click(consoleNav().getByRole("button", { name: "Members" }));
    expect(consoleNav().queryByRole("list", { name: "Assistants" })).toBeNull();
    fireEvent.click(consoleNav().getByRole("button", { name: "Assistants" }));
    expect(consoleNav().getByRole("list", { name: "Assistants" })).toBeTruthy();
  });

  it("switches to the Members screen without losing a draft", async () => {
    render(<Console serviceURL="https://service.example" />);
    await screen.findByText("No Assistants yet.");
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "New Assistant",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "New Assistant" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Kept draft" },
    });
    fireEvent.click(consoleNav().getByRole("button", { name: "Members" }));
    expect(screen.getByRole("heading", { name: "Members" })).toBeTruthy();
    expect(
      screen.getByDisplayValue("Kept draft").closest("[hidden]"),
    ).not.toBeNull();
    fireEvent.click(consoleNav().getByRole("button", { name: "Assistants" }));
    expect(
      screen.getByDisplayValue("Kept draft").closest("[hidden]"),
    ).toBeNull();
    expect(management.created).toHaveLength(1);
  });
});

describe("the Console locations", () => {
  it("pushes a path for each screen, and back and forward restore it", async () => {
    render(<Console serviceURL="https://service.example" />);
    await screen.findByText("No Assistants yet.");
    expect(window.location.pathname).toBe("/assistants");
    fireEvent.click(consoleNav().getByRole("button", { name: "API keys" }));
    expect(window.location.pathname).toBe("/api-keys");
    expect(
      await screen.findByRole("heading", { name: "API keys" }),
    ).toBeTruthy();
    fireEvent.click(consoleNav().getByRole("button", { name: "Usage" }));
    expect(window.location.pathname).toBe("/usage");
    expect(await screen.findByRole("heading", { name: "Usage" })).toBeTruthy();
    fireEvent.click(consoleNav().getByRole("button", { name: "Members" }));
    expect(window.location.pathname).toBe("/members");
    expect(currentPage("Members")).toBe("page");
    act(() => window.history.back());
    expect(await screen.findByRole("heading", { name: "Usage" })).toBeTruthy();
    expect(currentPage("Usage")).toBe("page");
    act(() => window.history.back());
    expect(
      await screen.findByRole("heading", { name: "API keys" }),
    ).toBeTruthy();
    act(() => window.history.forward());
    expect(await screen.findByRole("heading", { name: "Usage" })).toBeTruthy();
    expect(management.created).toHaveLength(1);
  });

  it("opens a deep link after sign-in and sends Clerk back to it", async () => {
    window.history.replaceState(null, "", "/usage");
    clerk.signedIn = false;
    const view = render(<Console serviceURL="https://service.example" />);
    expect(
      screen.getByText("Clerk sign-in to /usage, sign-up true"),
    ).toBeTruthy();
    clerk.signedIn = true;
    view.rerender(<Console serviceURL="https://service.example" />);
    expect(await screen.findByRole("heading", { name: "Usage" })).toBeTruthy();
    expect(window.location.pathname).toBe("/usage");
  });

  it("opens an Assistant's Knowledge Base from its path, and replaces an unknown path with /assistants", async () => {
    management.linkedAssistants = true;
    window.history.replaceState(null, "", "/assistants/a%2F1/knowledge-base");
    render(<Console serviceURL="https://service.example" />);
    expect(
      await screen.findByRole("region", { name: "Knowledge Base" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(management.created[0]?.paths).toContain(
        "/v1/assistants/a%2F1/knowledge-base",
      ),
    );
    expect(currentPage("Assistants")).toBe("page");
    cleanup();
    management.linkedAssistants = false;
    window.history.replaceState(null, "", "/nowhere?x=1#/factor-one");
    render(<Console serviceURL="https://service.example" />);
    await screen.findByText("No Assistants yet.");
    expect(
      `${window.location.pathname}${window.location.search}${window.location.hash}`,
    ).toBe("/assistants?x=1#/factor-one");
    cleanup();
    window.history.replaceState(null, "", "/assistants/%E0/knowledge-base");
    render(<Console serviceURL="https://service.example" />);
    await screen.findByText("No Assistants yet.");
    expect(window.location.pathname).toBe("/assistants");
  });

  it("leaves an Assistant's Knowledge Base for /assistants on an Organization switch, and stops the previous polls", async () => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout"],
    });
    try {
      management.linkedAssistants = true;
      window.history.replaceState(
        null,
        "",
        "/assistants/a1/knowledge-base#/state",
      );
      const view = render(<Console serviceURL="https://service.example" />);
      await screen.findByText("Reading…");
      const polls = (index: number) =>
        management.created[index]?.paths.filter((path) =>
          path.endsWith("/knowledge-base"),
        ).length;
      expect(polls(0)).toBe(1);
      clerk.organizationID = "org_B";
      view.rerender(<Console serviceURL="https://service.example" />);
      await screen.findByText("No Assistants yet.");
      expect(window.location.pathname).toBe("/assistants");
      expect(
        screen.queryByRole("region", { name: "Knowledge Base" }),
      ).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect([polls(0), polls(1)]).toEqual([1, 0]);
      expect(management.created.map((client) => client.closed)).toEqual([
        true,
        false,
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("replaces a previous Organization's Knowledge Base path that Back restores after a switch", async () => {
    management.linkedAssistants = true;
    window.history.replaceState(null, "", "/assistants/a1/knowledge-base");
    const view = render(<Console serviceURL="https://service.example" />);
    await screen.findByText("Reading…");
    expect(window.history.state).toEqual({ organizationID: "org_A" });
    fireEvent.click(consoleNav().getByRole("button", { name: "API keys" }));
    await screen.findByRole("heading", { name: "API keys" });
    clerk.organizationID = "org_B";
    view.rerender(<Console serviceURL="https://service.example" />);
    await screen.findByRole("heading", { name: "API keys" });
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe("/assistants"));
    expect(await screen.findByText("No Assistants yet.")).toBeTruthy();
    expect(window.history.state).toEqual({ organizationID: "org_B" });
    expect(
      management.created[1]?.paths.filter((path) =>
        path.endsWith("/knowledge-base"),
      ),
    ).toEqual([]);
  });

  it("keeps a deep link while Clerk loads the Organization, and stops polls on sign-out", async () => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout"],
    });
    try {
      management.linkedAssistants = true;
      window.history.replaceState(null, "", "/assistants/a1/knowledge-base");
      clerk.organizationID = undefined;
      const view = render(<Console serviceURL="https://service.example" />);
      clerk.organizationID = "org_A";
      view.rerender(<Console serviceURL="https://service.example" />);
      await screen.findByText("Reading…");
      expect(window.location.pathname).toBe("/assistants/a1/knowledge-base");
      clerk.signedIn = false;
      view.rerender(<Console serviceURL="https://service.example" />);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(
        management.created[0]?.paths.filter((path) =>
          path.endsWith("/knowledge-base"),
        ),
      ).toHaveLength(1);
      expect(management.created[0]?.closed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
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

function copilotConsole() {
  return (
    <Console
      serviceURL="https://service.example"
      copilot={{ assistantID: "a1" }}
    />
  );
}

function consoleRoot(): HTMLElement {
  return document.querySelector(".console") as HTMLElement;
}

describe("the Console Copilot shell", () => {
  const scrollIntoView = Element.prototype.scrollIntoView;

  beforeEach(() => {
    Element.prototype.scrollIntoView = () => undefined;
  });

  afterEach(() => {
    Element.prototype.scrollIntoView = scrollIntoView;
  });
  it("shows the Copilot to a customer Organization only, never in the Operator views", async () => {
    const copilot = { assistantID: "a1" };
    const view = render(
      <Console
        serviceURL="https://service.example"
        operatorOrganizationID="org_Operators"
        copilot={copilot}
      />,
    );
    expect(
      await screen.findByRole("button", { name: "Ask the Copilot" }),
    ).toBeTruthy();
    clerk.organizationID = "org_Operators";
    view.rerender(
      <Console
        serviceURL="https://service.example"
        operatorOrganizationID="org_Operators"
        copilot={copilot}
      />,
    );
    expect(
      await screen.findByRole("table", { name: "Organizations" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Ask the Copilot" }),
    ).toBeNull();
  });

  it("does not open the Copilot again by itself when the Member comes back to an Organization", async () => {
    const copilot = { assistantID: "a1" };
    const page = () => (
      <Console
        serviceURL="https://service.example"
        operatorOrganizationID="org_Operators"
        copilot={copilot}
      />
    );
    const view = render(page());
    fireEvent.click(
      await screen.findByRole("button", { name: "Ask the Copilot" }),
    );
    expect(
      screen.getByRole("complementary", { name: "Console Copilot" }),
    ).toBeTruthy();
    clerk.organizationID = "org_Operators";
    view.rerender(page());
    await screen.findByRole("table", { name: "Organizations" });
    clerk.organizationID = "org_A";
    view.rerender(page());
    await screen.findByRole("button", { name: "Ask the Copilot" });
    expect(
      screen.queryByRole("complementary", { name: "Console Copilot" }),
    ).toBeNull();
  });

  it("makes the page and the menu inert while the Copilot floats over them on a small screen", async () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === "(max-width: 799px)",
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia;
    try {
      render(
        <Console
          serviceURL="https://service.example"
          copilot={{ assistantID: "a1" }}
        />,
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Ask the Copilot" }),
      );
      const page = document.querySelector(".console-main") as HTMLElement;
      const menu = document.querySelector(".console-sidebar") as HTMLElement;
      expect(page.hasAttribute("inert")).toBe(true);
      expect(menu.hasAttribute("inert")).toBe(true);
      fireEvent.click(
        screen.getByRole("button", { name: "Close the Copilot" }),
      );
      expect(page.hasAttribute("inert")).toBe(false);
      expect(menu.hasAttribute("inert")).toBe(false);
    } finally {
      window.matchMedia = original;
    }
  });

  it("leaves the page usable next to the docked Copilot on a wide screen", async () => {
    render(
      <Console
        serviceURL="https://service.example"
        copilot={{ assistantID: "a1" }}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Ask the Copilot" }),
    );
    expect(document.querySelector(".console-main")?.hasAttribute("inert")).toBe(
      false,
    );
  });

  it("offers neither the Copilot nor its shortcut while access is checked", () => {
    clerk.getToken = () => new Promise(() => undefined);
    render(
      <Console
        serviceURL="https://service.example"
        copilot={{ assistantID: "a1" }}
      />,
    );
    fireEvent.keyDown(window, { key: "j", code: "KeyJ", metaKey: true });
    expect(
      screen.queryByRole("button", { name: "Ask the Copilot", hidden: true }),
    ).toBeNull();
    expect(document.querySelector(".copilot-panel")).toBeNull();
  });

  it("hides a closing Copilot at once when the Member changes the menu during its slide", async () => {
    render(
      <Console
        serviceURL="https://service.example"
        copilot={{ assistantID: "a1" }}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Ask the Copilot" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Close the Copilot" }));
    const panel = document.querySelector(".copilot-panel") as HTMLElement;
    expect(panel.dataset.leaving).toBeDefined();
    expect(panel.hidden).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Narrow the menu" }));
    expect(panel.hidden).toBe(true);
  });

  it("narrows the menu while the Copilot is open, and gives back the menu the Member chose", async () => {
    render(copilotConsole());
    fireEvent.click(
      await screen.findByRole("button", { name: "Ask the Copilot" }),
    );
    expect(consoleRoot().dataset.narrow).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Close the Copilot" }));
    expect(consoleRoot().dataset.narrow).toBeUndefined();
  });

  it("keeps the menu wide after the Member widened it next to the Copilot", async () => {
    render(copilotConsole());
    fireEvent.click(
      await screen.findByRole("button", { name: "Ask the Copilot" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Widen the menu" }));
    expect(consoleRoot().dataset.narrow).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Close the Copilot" }));
    expect(consoleRoot().dataset.narrow).toBeUndefined();
  });

  it("shows the Copilot again when the Member opens it during its exit slide", async () => {
    render(copilotConsole());
    const launcher = await screen.findByRole("button", {
      name: "Ask the Copilot",
    });
    fireEvent.click(launcher);
    fireEvent.click(screen.getByRole("button", { name: "Close the Copilot" }));
    const panel = document.querySelector(".copilot-panel") as HTMLElement;
    expect(panel.dataset.leaving).toBeDefined();
    fireEvent.click(launcher);
    expect(panel.dataset.leaving).toBeUndefined();
    expect(panel.hidden).toBe(false);
  });

  it("shows no Copilot after the Member switches straight to another customer Organization", async () => {
    const view = render(copilotConsole());
    fireEvent.click(
      await screen.findByRole("button", { name: "Ask the Copilot" }),
    );
    clerk.organizationID = "org_B";
    view.rerender(copilotConsole());
    await screen.findByRole("button", { name: "Ask the Copilot" });
    expect(document.querySelector(".copilot-panel")).toBeNull();
  });

  it("makes the page inert when the window narrows under the open Copilot", async () => {
    const original = window.matchMedia;
    const listeners = new Set<() => void>();
    let small = false;
    window.matchMedia = ((query: string) => ({
      get matches() {
        return query === "(max-width: 799px)" && small;
      },
      addEventListener: (_type: string, listener: () => void) =>
        listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) =>
        listeners.delete(listener),
    })) as unknown as typeof window.matchMedia;
    try {
      render(copilotConsole());
      fireEvent.click(
        await screen.findByRole("button", { name: "Ask the Copilot" }),
      );
      const page = document.querySelector(".console-main") as HTMLElement;
      expect(page.hasAttribute("inert")).toBe(false);
      small = true;
      act(() => listeners.forEach((listener) => listener()));
      expect(page.hasAttribute("inert")).toBe(true);
    } finally {
      window.matchMedia = original;
    }
  });
});

describe("the Operator mode", () => {
  it("opens the Operator views in the Operators' Clerk Organization, and no customer view", async () => {
    clerk.organizationID = "org_Operators";
    window.history.replaceState(null, "", "/assistants");
    render(
      <Console
        serviceURL="https://service.example"
        operatorOrganizationID="org_Operators"
      />,
    );
    expect(
      await screen.findByRole("table", { name: "Organizations" }),
    ).toBeTruthy();
    expect(
      consoleNav()
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Organizations", "Usage", "Operators"]);
    expect(currentPage("Organizations")).toBe("page");
    expect(window.location.pathname).toBe("/organizations");
    expect(management.created[0]?.paths).toEqual([
      "/v1/operator/organizations",
    ]);
    fireEvent.click(consoleNav().getByRole("button", { name: "Usage" }));
    expect(
      await screen.findByRole("heading", {
        name: "Usage of every Organization",
      }),
    ).toBeTruthy();
    expect(await screen.findByText("No usage in this month.")).toBeTruthy();
    expect(window.location.pathname).toBe("/operator/usage");
  });

  it("keeps a customer Organization on its own views, even on an Operator path", async () => {
    window.history.replaceState(null, "", "/organizations?x=1#/h");
    render(
      <Console
        serviceURL="https://service.example"
        operatorOrganizationID="org_Operators"
      />,
    );
    await screen.findByText("No Assistants yet.");
    expect(
      `${window.location.pathname}${window.location.search}${window.location.hash}`,
    ).toBe("/assistants?x=1#/h");
    expect(
      consoleNav().queryByRole("button", { name: "Organizations" }),
    ).toBeNull();
    expect(management.created[0]?.paths).not.toContain(
      "/v1/operator/organizations",
    );
  });

  it("moves the path to the side's view when the Member switches between a customer and the Operators", async () => {
    window.history.replaceState(null, "", "/organizations");
    const view = render(
      <Console
        serviceURL="https://service.example"
        operatorOrganizationID="org_Operators"
      />,
    );
    await screen.findByText("No Assistants yet.");
    expect(window.location.pathname).toBe("/assistants");
    clerk.organizationID = "org_Operators";
    view.rerender(
      <Console
        serviceURL="https://service.example"
        operatorOrganizationID="org_Operators"
      />,
    );
    expect(
      await screen.findByRole("table", { name: "Organizations" }),
    ).toBeTruthy();
    expect(window.location.pathname).toBe("/organizations");
    clerk.organizationID = "org_A";
    view.rerender(
      <Console
        serviceURL="https://service.example"
        operatorOrganizationID="org_Operators"
      />,
    );
    await screen.findByText("No Assistants yet.");
    expect(window.location.pathname).toBe("/assistants");
  });

  it("keeps an Operator deep link while Clerk loads the Organization", async () => {
    clerk.organizationID = undefined;
    window.history.replaceState(null, "", "/operator/usage");
    const view = render(
      <Console
        serviceURL="https://service.example"
        operatorOrganizationID="org_Operators"
      />,
    );
    expect(window.location.pathname).toBe("/operator/usage");
    clerk.organizationID = "org_Operators";
    view.rerender(
      <Console
        serviceURL="https://service.example"
        operatorOrganizationID="org_Operators"
      />,
    );
    expect(
      await screen.findByRole("heading", {
        name: "Usage of every Organization",
      }),
    ).toBeTruthy();
    expect(window.location.pathname).toBe("/operator/usage");
  });
});
