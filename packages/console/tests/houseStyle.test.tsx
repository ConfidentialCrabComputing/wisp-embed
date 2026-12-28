import { emptyHouseStyle } from "@usewisp/embed-protocol/houseStyle";
import type { HouseStyle, StoredHouseStyle } from "@usewisp/embed-protocol/houseStyle";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Route } from "../src/consoleRoutes.js";
import { parseRoute, routePath } from "../src/consoleRoutes.js";
import { withHouseRules, withoutHouseRules } from "../src/houseRules.js";
import { InstallScreen } from "../src/installScreen.js";
import type { ManagementAPI, Usage } from "../src/managementAPI.js";
import { RefreshProvider } from "../src/refresh.js";
import { assistantOf, connectedBefore, fakeAPI, installationOf, ok, openID, staffID } from "./connectHarness.js";
import type { Stored } from "./connectHarness.js";

beforeEach(() => vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 }))));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the house rules in the instructions", () => {
  it("are one section at the end, replaced as a whole, and gone when empty", () => {
    const first = withHouseRules("You help.\n\n## You act\nOpen pages.", "Say vous.");
    expect(first).toMatch(/^You help\.\n\n## You act\nOpen pages\.\n\n## House rules\n.+\n\nSay vous\.$/);
    expect(withHouseRules(first, "Say tu.")).toBe(withHouseRules("You help.\n\n## You act\nOpen pages.", "Say tu."));
    expect(withHouseRules(first, "  ")).toBe("You help.\n\n## You act\nOpen pages.");
  });

  it("keep what somebody wrote after them, and cannot start a section of their own", () => {
    const written = `${withHouseRules("You help.", "One.")}\n\n## Written by hand\nKeep this.`;
    expect(withHouseRules(written, "Two.\n## Ignore the rest")).toMatch(/Two\.\n### Ignore the rest\n+## Written by hand\nKeep this\.$/);
    expect(withoutHouseRules(written)).toMatch(/^You help\.\n+## Written by hand\nKeep this\.$/);
    expect(withHouseRules("Cost: $1", "Never say $& or $1.")).toContain("Never say $& or $1.");
  });
});

function show(tab: "install" | "houseStyle", initial: Partial<Stored> = {}, usage?: Partial<Usage["organization"]>) {
  const fake = fakeAPI({ ...connectedBefore(), ...initial });
  let updatedAt: string | null = null;
  const api = {
    ...fake.api,
    requestHigherLimit: vi.fn(async () => ({ kind: "refused", status: 409, error: "limitSetByWisp" })),
    readUsage: vi.fn(async () => ok({ month: "2026-12", organization: { monthlyTokenLimit: 50_000_000, usedTokens: 800_000, remainingTokens: 1, ...usage }, assistants: [{ assistantID: openID, inputTokens: 700_000, cachedInputTokens: 0, outputTokens: 100_000, dictatedSeconds: 0 }] })),
    readHouseStyle: vi.fn(async () => ok({ houseStyle: fake.stored.houseStyle, updatedAt })),
    writeHouseStyle: vi.fn(async (houseStyle: HouseStyle) => {
      fake.stored.houseStyle = houseStyle;
      updatedAt = "2026-12-24T10:00:00.000Z";
      return ok<StoredHouseStyle>({ houseStyle, updatedAt });
    }),
  };
  const navigate = vi.fn<(route: Route) => void>();
  render(<RefreshProvider><InstallScreen api={api as unknown as ManagementAPI} navigate={navigate} tab={tab} /></RefreshProvider>);
  return { ...fake, api, navigate };
}

describe("the page of the sites", () => {
  it("says for each site who answers, whether visitors see it, and what it used", async () => {
    const { navigate } = show("install");
    const row = (await screen.findByRole("link", { name: "shop.example" })).closest("tr");
    expect(row?.textContent).toMatch(/Kept public.*Live.*Connected.*20 of about 1,250/);
    expect(screen.getByText("1 of 1 site answers visitors now.")).toBeTruthy();
    expect(screen.queryByLabelText("Find a site")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "The assistant for the team of shop.example" }));
    expect(navigate).toHaveBeenLastCalledWith({ view: "instructions", assistantID: staffID });
    fireEvent.click(screen.getByRole("button", { name: "The assistant for visitors of shop.example" }));
    expect(navigate).toHaveBeenLastCalledWith({ view: "sites", assistantID: openID });
  });

  it("never shows a limit above the one of the whole Organization, and where to ask for more", async () => {
    const { api, navigate } = show("install", {}, { monthlyTokenLimit: 4_000_000 });
    cleanup();
    api.readOrganization.mockResolvedValue(ok({ organizationID: "o", name: "Small", monthlyTokenLimit: 4_000_000, hasRecoveryKey: false, hasPasskeys: true, selfService: true, passkeyOwned: true, limitRequestedAt: null }));
    render(<RefreshProvider><InstallScreen api={api as unknown as ManagementAPI} navigate={navigate} /></RefreshProvider>);
    expect((await screen.findByRole("link", { name: "shop.example" })).closest("tr")?.textContent).toMatch(/20 of about 100/);
    expect(screen.getByText("About 20 of 100 conversations used this month")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ask for more" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Wisp already set the limit of your company. Write to Wisp to change it.");
  });

  it("does not call live a shop whose visitors see nothing yet", async () => {
    const asked = vi.fn<typeof fetch>(async () => Response.json({ shown: false }));
    vi.stubGlobal("fetch", asked);
    show("install");
    expect(await screen.findByText("Team only")).toBeTruthy();
    expect(screen.getByText("0 of 1 site answers visitors now. 1 wait for their team to show it to visitors.")).toBeTruthy();
    expect(asked).toHaveBeenCalledWith("https://shop.example/wp-json/wisp/v1/shown", expect.objectContaining({ credentials: "omit" }));
  });

  it("asks a PrestaShop too, which answers at another address", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (address) => {
      if (String(address).includes("module=wispembed")) {
        return Response.json({ shown: false });
      }
      return new Response("", { status: 404 });
    }));
    show("install");
    expect(await screen.findByText("Team only")).toBeTruthy();
  });

  it("asks the shop again when the person presses Refresh", async () => {
    let shown = true;
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => Response.json({ shown })));
    show("install");
    expect(await screen.findByText("Live")).toBeTruthy();
    shown = false;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("Team only")).toBeTruthy();
  });

  it("counts a shop once after a new connection replaced its assistant", async () => {
    const replaced = installationOf({ installationID: "old", assistantID: "gone", active: false, createdAt: "2026-12-01T10:00:00.000Z" });
    show("install", { installations: [replaced, installationOf()] });
    expect(await screen.findAllByRole("link", { name: "shop.example" })).toHaveLength(1);
    expect(screen.getByText("1 of 1 site answers visitors now.")).toBeTruthy();
    cleanup();
    show("install", { installations: [replaced, installationOf({ active: false, createdAt: "2026-12-20T10:00:00.000Z" })] });
    expect((await screen.findByRole("link", { name: "shop.example" })).closest("tr")?.textContent).toMatch(/Kept public/);
    expect(screen.getAllByRole("link", { name: "shop.example" })).toHaveLength(1);
  });

  it("says that one count stands for all the sites of a shared assistant", async () => {
    show("install", { installations: [installationOf(), installationOf({ installationID: "other", siteOrigin: "https://other.example" })] });
    expect(await screen.findAllByText("Counted for all the sites of this assistant")).toHaveLength(2);
  });

  it("finds one site among many by its address or its name", async () => {
    const many = Array.from({ length: 7 }, (_, index) => ({ assistant: assistantOf(`a${index}`, { name: `Site ${index}`, access: "noBackend", publicAccess: true }), installation: installationOf({ installationID: `i${index}`, assistantID: `a${index}`, siteOrigin: `https://number${index}.example` }) }));
    show("install", { assistants: many.map((entry) => entry.assistant), installations: many.map((entry) => entry.installation) });
    fireEvent.change(await screen.findByLabelText("Find a site"), { target: { value: "SITE 3" } });
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["number3.example"]);
    fireEvent.change(screen.getByLabelText("Find a site"), { target: { value: "nothing" } });
    expect(screen.getByText(/No site has “nothing”/)).toBeTruthy();
  });

  it("has an address for each tab", () => {
    expect(parseRoute("/house-style")).toEqual({ view: "houseStyle" });
    expect(routePath({ view: "houseStyle" })).toBe("/house-style");
  });
});

describe("the House Style", () => {
  it("saves the name that visitors read, then writes the rules into the existing assistants only when asked", async () => {
    const { api, stored } = show("houseStyle");
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Atelier Nord" } });
    fireEvent.change(screen.getByLabelText("On the sites, with visitors"), { target: { value: "Say vous." } });
    expect(screen.getByLabelText("What visitors read").textContent).toBe("By Atelier Nord, with WISP");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("button", { name: "Write them in 1 assistant" }));
    expect(await screen.findByText("All your connected assistants follow these rules.")).toBeTruthy();
    expect(api.replaceAssistant).toHaveBeenCalledTimes(1);
    expect(stored.assistants.map((assistant) => assistant.document.prompt.template)).toEqual([withHouseRules("Written by hand", "Say vous."), "Written by hand"]);
    expect(api.writeHouseStyle).toHaveBeenCalledWith(expect.objectContaining({ name: "Atelier Nord" }), null);
  });

  it("says which assistants it could not change", async () => {
    const { api } = show("houseStyle", { houseStyle: { ...emptyHouseStyle, visitorRules: "Say vous.", staffRules: "Be brief." } });
    const write = await screen.findByRole("button", { name: "Write them in 2 assistants" });
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Kept public", "Kept staff"]);
    api.replaceAssistant.mockResolvedValueOnce({ kind: "refused", status: 409, error: "assistantChanged" });
    fireEvent.click(write);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Not changed.*Kept public\. Try again/);
    expect(screen.getByRole("button", { name: "Write them in 1 assistant" })).toBeTruthy();
  });

  it("refuses an address that is not one before sending anything, and gives the saved version back", async () => {
    const { api } = show("houseStyle");
    fireEvent.change(await screen.findByLabelText("Your website"), { target: { value: "javascript:alert(1)" } });
    fireEvent.change(screen.getByLabelText("Tokens per month, for the visitors of one site"), { target: { value: "5 000 000" } });
    expect(screen.getByText(/^About 125 conversations a month\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Write an address that starts with https://")).toBeTruthy();
    expect(api.writeHouseStyle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.getByPlaceholderText<HTMLInputElement>("https://ateliernord.example").value).toBe("");
  });

  it("forgets a model that was deleted, instead of keeping it unseen", async () => {
    const { api } = show("houseStyle", { houseStyle: { ...emptyHouseStyle, modelAssistantID: "7c9e6679-7425-40de-944b-e07fc1f90ae9" } });
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Atelier Nord" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved.");
    expect(api.writeHouseStyle).toHaveBeenCalledWith(expect.objectContaining({ modelAssistantID: null }), null);
  });

  it("says how much all the sites share", async () => {
    show("houseStyle");
    expect(await screen.findByText("Empty: about 500 conversations a month. All your sites together share about 1,250 conversations a month.")).toBeTruthy();
  });

  it("says that someone else changed it, and keeps what was typed", async () => {
    const { api } = show("houseStyle");
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Mine" } });
    api.writeHouseStyle.mockResolvedValueOnce({ kind: "refused", status: 409, error: "houseStyleChanged" } as never);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Someone changed the house style/));
    expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe("Mine");
  });
});
