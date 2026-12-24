import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { defaultPresentation } from "@usewisp/embed-protocol/installation";
import type { Installation } from "@usewisp/embed-protocol/installation";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Assistant, AssistantDocument } from "../src/assistantForm.js";
import { toDraft } from "../src/assistantForm.js";
import { parseRoute, routePath } from "../src/consoleRoutes.js";
import { draftChanges } from "../src/draftChanges.js";
import { pageClientTools } from "../src/installPreset.js";
import { actsOnPage, withoutPageActions, withPageActions } from "../src/pageActions.js";
import { installState } from "../src/siteState.js";
import { openListed, openTab, RoutedConsole, save } from "./assistantPages.js";
import { assistant, document, fakeClient, json, models } from "./fixtures.js";
import type { FakeClient } from "./fixtures.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const assistantID = "11111111-1111-4111-8111-111111111111";
const look = defaultPresentation("Shop");

function site(overrides: Partial<Installation> = {}): Installation {
  return { installationID: "22222222-2222-4222-8222-222222222222", assistantID, siteOrigin: "https://shop.example", panelOrigin: "https://panel.example", active: true, createdAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z", ...overrides };
}

function shop(changes: Partial<AssistantDocument> = {}): Assistant {
  return assistant({
    assistantID,
    document: { ...document, name: "Shop", prompt: { template: "You help visitors.", variables: [] }, limits: { ...document.limits, imagesPerMessage: 0, documentsPerMessage: 0, tokensPerDay: 50_000, tokensPerMonth: 1_000_000, concurrentTurns: 3 }, dictation: false, access: "noBackend", publicAccess: true, allowedOrigins: ["https://shop.example"], ...changes },
  });
}

interface Stored {
  assistant: Assistant;
  sites: Installation[];
  isPublished?: boolean;
}

function service(stored: Stored): FakeClient {
  return fakeClient((request) => {
    const path = request.path.split("?")[0] ?? "";
    if (path === "/v1/models") {
      return json(200, { models });
    }
    if (path === "/v1/assistants") {
      return json(200, { assistants: [stored.assistant] });
    }
    if (path.endsWith("/appearance")) {
      let published = null;
      if (stored.isPublished !== false) {
        published = { version: 1, publishedAt: "2026-01-02T00:00:00.000Z", presentation: look };
      }
      return json(200, { assistantID, draft: look, published, updatedAt: null });
    }
    if (path === "/v1/installations" && request.method === "POST") {
      const { siteOrigin } = request.body as { siteOrigin: string };
      const added = site({ installationID: "33333333-3333-4333-8333-333333333333", siteOrigin });
      stored.sites = [...stored.sites, added];
      return json(201, added);
    }
    if (path === "/v1/installations") {
      return json(200, { panelBase: "https://panel.example", installations: stored.sites });
    }
    if (path.endsWith("/active")) {
      stored.sites = stored.sites.map((entry) => ({ ...entry, active: (request.body as { active: boolean }).active }));
      return json(200, stored.sites[0]);
    }
    if (path.startsWith("/v1/installations/") && request.method === "DELETE") {
      stored.sites = [];
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/knowledge-base")) {
      return json(200, { revision: 1, files: [] });
    }
    if (request.method === "PUT") {
      const body = request.body as AssistantDocument;
      stored.assistant = { ...stored.assistant, updatedAt: "2026-01-05T00:00:00.000Z", document: { ...body, publicAccess: stored.assistant.document.publicAccess } };
    }
    return json(200, stored.assistant);
  });
}

function open(stored: Stored, view: "sites" | "instructions" | "knowledgeBase" = "sites"): FakeClient {
  const client = service(stored);
  render(<RoutedConsole client={client} start={{ view, assistantID }} />);
  return client;
}

const banner = () => screen.findByRole("region", { name: "State" });

describe("the state line of Install", () => {
  it("names the one thing to do next, in the order the service needs it", () => {
    const off = shop({ publicAccess: false });
    expect(installState(off, [], false)).toMatchObject({ tone: "todo", next: "addSite" });
    expect(installState(off, [site({ active: false })], false)).toMatchObject({ next: "enable", title: "Off on shop.example" });
    expect(installState(shop({ publicAccess: false, allowedOrigins: ["https://other.example"] }), [site()], false)).toMatchObject({ tone: "bad", next: "allow", title: "Blocked on shop.example" });
    expect(installState(off, [site()], false)).toMatchObject({ next: "publish" });
    expect(installState(off, [site()], true)).toMatchObject({ next: "turnOn" });
    expect(installState(shop(), [site()], true)).toEqual({ tone: "good", title: "Live on shop.example", text: "Visitors get answers on its pages." });
  });

  it("counts only the sites that answer", () => {
    const wide = shop({ allowedOrigins: ["https://shop.example", "https://staging.example"] });
    const staging = site({ installationID: "4", siteOrigin: "https://staging.example" });
    expect(installState(wide, [site(), staging], true)).toMatchObject({ title: "Live on 2 sites", text: "Visitors get answers on shop.example and staging.example." });
    expect(installState(wide, [site(), { ...staging, active: false }], true).title).toBe("Live on shop.example");
  });

  it("shows live with the script to copy, and marks the Assistant in the list", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    open({ assistant: shop(), sites: [site()] });
    expect((await banner()).textContent).toContain("Live on shop.example");
    fireEvent.click(screen.getByRole("button", { name: "Copy the script" }));
    await screen.findByText("Copied");
    expect(writeText).toHaveBeenCalledWith('<script defer src="https://panel.example/embed/v1/22222222-2222-4222-8222-222222222222.js" referrerpolicy="no-referrer"></script>');
    expect(screen.getByRole("link", { name: "Open shop.example" }).getAttribute("href")).toBe("https://shop.example/#wisp-check");
    expect(within(screen.getByRole("list", { name: "Assistants" })).getByText("Live")).toBeTruthy();
  });

  it("shows no script to paste on a site that has the WordPress extension", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => Response.json({ shown: true })));
    open({ assistant: shop(), sites: [site()] });
    expect(await screen.findByText("The Wisp extension put it on this WordPress site. You have nothing to paste.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy the script" })).toBeNull();
    vi.unstubAllGlobals();
  });

  it("leads from an unpublished look to Appearance", async () => {
    open({ assistant: shop({ publicAccess: false }), sites: [site()], isPublished: false });
    await banner();
    fireEvent.click(screen.getByRole("button", { name: "Open Appearance" }));
    expect((await screen.findAllByRole("button", { name: "Publish" })).length).toBe(1);
  });

  it("can still be paused, or turned on for the code of the Organization, without a site", async () => {
    const stored = { assistant: shop(), sites: [] };
    open(stored);
    await banner();
    expect(screen.getByText(/Only your own code can use it now/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pause it" })).toBeTruthy();
    cleanup();
    open({ assistant: shop({ publicAccess: false }), sites: [] });
    await banner();
    fireEvent.click(screen.getByRole("button", { name: "Turn it on for your code" }));
    expect(screen.getByRole("dialog").textContent).toContain("Let Shop answer visitors?");
  });

  it("asks before it turns a site off or deletes it, and says what visitors lose", async () => {
    const client = open({ assistant: shop(), sites: [site()] });
    await banner();
    fireEvent.click(screen.getByRole("button", { name: "Delete this site" }));
    expect(screen.getByRole("dialog").textContent).toContain("Visitors lose the way back to their conversations");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Turn off on this site" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Turn it off" }));
    await screen.findByText("Off on shop.example");
    expect(client.requests.filter((request) => request.method === "DELETE")).toEqual([]);
    expect(screen.getByText("shop.example is off.")).toBeTruthy();
  });

  it("says so when the sites cannot be read", async () => {
    render(<RoutedConsole client={fakeClient((request) => {
      if (request.path === "/v1/models") {
        return json(200, { models });
      }
      if (request.path === "/v1/assistants") {
        return json(200, { assistants: [shop()] });
      }
      return json(503, { error: "memberAuthUnavailable" });
    })} start={{ view: "sites", assistantID }} />);
    expect(await screen.findByText("The sites could not be loaded. Select Refresh to try again.")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Sign-in verification is unavailable right now. Try again shortly.");
  });
});

describe("one Assistant over several tabs", () => {
  it("keeps what is typed while the Member changes tab, says what a save changes, and saves it once", async () => {
    const client = open({ assistant: shop(), sites: [site()] }, "instructions");
    await screen.findByDisplayValue("Shop");
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Be brief." } });
    openTab("Settings");
    fireEvent.change(screen.getByLabelText("Delete a conversation after"), { target: { value: "2" } });
    expect(screen.getByText("Instructions, How long conversations are kept")).toBeTruthy();
    openTab("Knowledge");
    await screen.findByText("No files yet");
    openTab("Instructions, not saved");
    expect((screen.getByLabelText("Instructions") as HTMLTextAreaElement).value).toBe("Be brief.");
    save();
    await screen.findByText("Saved Shop. It applies from the next message.");
    const writes = client.requests.filter((request) => request.method === "PUT");
    expect(writes).toHaveLength(1);
    expect(writes[0]?.body).toMatchObject({ prompt: { template: "Be brief." }, retentionMinutes: 120 });
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
  });

  it("opens the tab of a field to correct when it is not on the shown one", async () => {
    const client = open({ assistant: shop(), sites: [] }, "instructions");
    await screen.findByDisplayValue("Shop");
    openTab("Settings");
    fireEvent.change(screen.getByLabelText("Tokens per day, for all visitors"), { target: { value: "" } });
    openTab("Instructions");
    save();
    expect(await screen.findByText("Correct what is marked in red in Settings, then save again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Settings, to correct" }).getAttribute("aria-current")).toBe("page");
    expect(window.document.activeElement).toBe(screen.getByLabelText("Tokens per day, for all visitors"));
    expect(client.requests.filter((request) => request.method === "PUT")).toEqual([]);
  });

  it("keeps an unsaved look on other tabs, and asks before another Assistant drops it", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    open({ assistant: shop(), sites: [site()] });
    await banner();
    openTab("Appearance");
    fireEvent.change(await screen.findByLabelText("Name that visitors see"), { target: { value: "Ada" } });
    openTab("Install");
    expect(screen.getByRole("button", { name: "Appearance, not saved" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New Assistant" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    openTab("Appearance");
    expect((screen.getByLabelText("Name that visitors see") as HTMLInputElement).value).toBe("Ada");
  });

  it("adds a site beside unsaved edits, and a later save keeps its address", async () => {
    const stored = { assistant: shop(), sites: [site()] };
    const client = open(stored, "instructions");
    fireEvent.change(await screen.findByLabelText("Instructions"), { target: { value: "Be brief." } });
    openTab("Install");
    await banner();
    fireEvent.click(screen.getByRole("button", { name: "Add another site" }));
    fireEvent.change(screen.getByLabelText("Address of the site"), { target: { value: "https://staging.example/page" } });
    fireEvent.click(screen.getByRole("button", { name: "Add the site" }));
    await screen.findByText("staging.example is added. Copy its script.");
    openTab("Instructions");
    save();
    await screen.findByText("Saved Shop. It applies from the next message.");
    const last = client.requests.filter((request) => request.method === "PUT").at(-1);
    expect(last?.path).toContain("ifUpdatedAt=2026-01-05");
    expect(last?.body).toMatchObject({ prompt: { template: "Be brief." }, allowedOrigins: ["https://shop.example", "https://staging.example"] });
  });
});

describe("the actions on the page", () => {
  const acting = toDraft(shop({ clientTools: [...pageClientTools, ...document.clientTools] }).document);

  it("goes off and on without touching the tools and the text of the Assistant", () => {
    const off = withoutPageActions(acting);
    expect(actsOnPage(off)).toBe(false);
    expect(off.clientTools.map((tool) => tool.name)).toEqual(["getBalance"]);
    expect(withPageActions(off, acting)).toEqual(acting);
    const plain = toDraft(shop().document);
    const on = withPageActions(plain, plain);
    expect(on.clientTools).toHaveLength(pageClientTools.length + 1);
    expect(withoutPageActions(on)).toEqual(plain);
  });

  it("counts as one change", () => {
    expect(draftChanges(withoutPageActions(acting), acting)).toEqual([{ view: "settings", label: "Actions on the page" }]);
  });
});

describe("the addresses of an Assistant", () => {
  it("keep the old ones and give each tab its own", () => {
    const paths = ["instructions", "knowledge-base", "appearance", "install", "settings"].map((tab) => `/assistants/a1/${tab}`);
    expect(paths.map((path) => parseRoute(path).view)).toEqual(["instructions", "knowledgeBase", "appearance", "sites", "settings"]);
    expect(paths.map((path) => routePath(parseRoute(path)))).toEqual(paths);
    expect(parseRoute("/assistants/a1/unknown")).toEqual({ view: "assistants" });
  });

  it("opens the first Assistant on its instructions at /assistants", async () => {
    render(<RoutedConsole client={service({ assistant: shop(), sites: [] })} />);
    await openListed("Shop");
    expect(screen.getByRole("button", { name: "Instructions" }).getAttribute("aria-current")).toBe("page");
  });
});
