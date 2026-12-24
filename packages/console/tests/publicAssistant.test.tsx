import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { defaultPresentation } from "@usewisp/embed-protocol/installation";
import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import { afterEach, describe, expect, it } from "vitest";
import type { AssistantDocument } from "../src/assistantForm.js";
import { integrationSnippet } from "../src/developerNotes.js";
import { RefreshProvider } from "../src/refresh.js";
import { refusalMessage } from "../src/workspaceMessages.js";
import { openListed, openTab, RoutedConsole, save } from "./assistantPages.js";
import { assistant, document, fakeClient, json, models } from "./fixtures.js";
import type { Answer, FakeClient } from "./fixtures.js";

afterEach(() => {
  cleanup();
});

const publicDocument: AssistantDocument = {
  ...document,
  name: "Docs helper",
  prompt: { template: "You help on the docs.", variables: [] },
  limits: { ...document.limits, imagesPerMessage: 0, documentsPerMessage: 0, tokensPerDay: 50_000, tokensPerMonth: 1_000_000, concurrentTurns: 3 },
  dictation: false,
  access: "noBackend",
  publicAccess: false,
};

const assistantID = "11111111-1111-4111-8111-111111111111";
const look = defaultPresentation("Docs helper");
const site = { installationID: "22222222-2222-4222-8222-222222222222", assistantID, siteOrigin: "https://app.example.com", panelOrigin: "https://panel.example.com", active: true, createdAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" };

type Handler = (request: ManagementRequest) => Answer | undefined;

function service(stored: ReturnType<typeof assistant>[], override: Handler = () => undefined): FakeClient {
  return fakeClient((request) => {
    const answer = override(request);
    if (answer) {
      return answer;
    }
    if (request.path === "/v1/models") {
      return json(200, { models });
    }
    if (request.path === "/v1/installations") {
      return json(200, { panelBase: "https://panel.example.com", installations: [site] });
    }
    if (request.path.endsWith("/appearance")) {
      return json(200, { assistantID: site.assistantID, draft: look, published: { version: 1, publishedAt: "2026-01-02T00:00:00.000Z", presentation: look }, updatedAt: null });
    }
    if (request.method === "GET" && request.path === "/v1/assistants") {
      return json(200, { assistants: stored });
    }
    if (request.method === "GET") {
      return json(200, stored.find((entry) => request.path.endsWith(entry.assistantID)));
    }
    if (request.method === "POST") {
      const created = assistant({ assistantID: `a${stored.length + 1}`, document: request.body as AssistantDocument });
      stored.push(created);
      return json(201, created);
    }
    if (request.path.split("?")[0]?.endsWith("/public-access")) {
      const index = stored.findIndex((entry) => request.path.includes(entry.assistantID));
      const kept = stored[index] as ReturnType<typeof assistant>;
      const { publicAccess } = request.body as { publicAccess: boolean };
      stored[index] = assistant({ ...kept, updatedAt: "2026-01-03T00:00:00.000Z", document: { ...kept.document, publicAccess } });
      return json(200, stored[index]);
    }
    const index = stored.findIndex((entry) => request.path.split("?")[0]?.endsWith(entry.assistantID));
    const kept = stored[index] as ReturnType<typeof assistant>;
    const body = request.body as AssistantDocument;
    const replaced = assistant({ ...kept, updatedAt: "2026-01-03T00:00:00.000Z", document: { ...body, publicAccess: body.publicAccess ?? kept.document.publicAccess } });
    stored[index] = replaced;
    return json(200, replaced);
  });
}

function renderWith(client: FakeClient) {
  return render(
    <RoutedConsole client={client} />,
  );
}

function startingWith(label: string): RegExp {
  return new RegExp(`^${label.replace(/[()]/g, "\\$&")}`);
}

function change(label: string, value: string): void {
  fireEvent.change(screen.getAllByLabelText(startingWith(label))[0] as HTMLElement, { target: { value } });
}

function writes(client: FakeClient, method: string): ManagementRequest[] {
  return client.requests.filter((request) => request.method === method);
}

function field(label: string): HTMLInputElement {
  return screen.getAllByLabelText(label)[0] as HTMLInputElement;
}

describe("an Assistant without a backend in the Console", () => {
  it("is chosen at creation, with its risks, its required budgets and uploads and dictation off, and is created suspended", async () => {
    const stored: ReturnType<typeof assistant>[] = [];
    const client = service(stored);
    renderWith(client);
    await screen.findByText("No Assistants yet.");
    await waitFor(() => expect(client.requests.some((request) => request.path === "/v1/models")).toBe(true));
    const button = screen.getByRole("button", { name: "New Assistant" }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("radio", { name: "Visitors of a website" }));
    const notes = screen.getByRole("region", { name: "Who can read a conversation" });
    expect(notes.textContent).toContain("any script on your site");
    expect(notes.textContent).toContain("nobody can get the conversation back");
    expect(notes.textContent).toContain("a program can still call it");
    const voice = () => screen.getByRole("switch", { name: "Let people speak instead of typing" }) as HTMLInputElement;
    const counts = () => [field("Images per message").value, field("Documents per message").value];
    expect(voice().disabled).toBe(true);
    expect(counts()).toEqual(["0", "0"]);
    expect(field("Images per message").disabled).toBe(true);
    expect(field("Tokens per day, for all visitors").placeholder).toBe("Required");
    fireEvent.click(screen.getByRole("radio", { name: "People who sign in to your product" }));
    expect(counts()).toEqual(["5", "5"]);
    expect(field("Images per message").disabled).toBe(false);
    fireEvent.click(screen.getByRole("radio", { name: "Visitors of a website" }));
    expect(counts()).toEqual(["0", "0"]);
    change("Speech per day, for all visitors", "10");
    expect(voice().disabled).toBe(false);
    change("Speech per day, for all visitors", "");
    expect(voice().disabled).toBe(true);
    change("Files per day, for all visitors", "5");
    expect(counts()).toEqual(["0", "0"]);
    change("Images per message", "3");
    change("Files per day, for all visitors", "");
    change("Files per day, for all visitors", "6");
    expect(field("Images per message").value).toBe("3");
    change("Files per day, for all visitors", "");
    change("Name", "Docs helper");
    change("Instructions", "You help on the {{plan}} plan.");
    save("Create Assistant");
    expect((await screen.findAllByText("Set this limit. Nobody signs in, so it is what caps your spending.")).length).toBe(3);
    expect(screen.getByText("Add at least one address.")).toBeTruthy();
    expect(screen.getByText("Visitors do not sign in, so nothing fills {{plan}}. Remove it.")).toBeTruthy();
    expect(writes(client, "POST")).toEqual([]);
    change("Instructions", "You help on the docs.");
    change("Tokens per day, for all visitors", "50,000");
    change("Tokens per month, for all visitors", "1000000");
    change("Answers at the same time, for all visitors", "3");
    change("Allowed addresses, one per line", "https://docs.example.com");
    save("Create Assistant");
    await screen.findByText("Created Docs helper. Next, give it files in Knowledge.");
    expect(writes(client, "POST").map((request) => request.body)).toEqual([
      expect.objectContaining({ access: "noBackend", publicAccess: false, dictation: false, limits: expect.objectContaining({ imagesPerMessage: 0, documentsPerMessage: 0, tokensPerDay: 50000 }) }),
    ]);
    expect(screen.queryByRole("radio", { name: "Visitors of a website" })).toBeNull();
    openTab("Settings");
    change("Files per day, for all visitors", "100");
    change("Images per message", "2");
    change("Documents per message", "2");
    save();
    expect(await screen.findByText("Set this limit to accept documents.")).toBeTruthy();
    change("Documents read at the same time", "2");
    save();
    await waitFor(() => expect(writes(client, "PUT")).toHaveLength(1));
    expect(writes(client, "PUT")[0]?.body).toEqual(expect.objectContaining({ limits: expect.objectContaining({ imagesPerMessage: 2, documentsPerMessage: 2, attachmentBytesPerDay: 100 * 1024 * 1024, concurrentDocumentReads: 2 }) }));
  });

  it("shows the integration settings to developers, and saves edits without the mode switch", async () => {
    const client = service([assistant({ assistantID, document: publicDocument })]);
    renderWith(client);
    await openListed("Docs helper");
    change("Name", "Docs helper v2");
    openTab("Install");
    const settings = await screen.findByLabelText("Integration settings");
    expect(within(settings).getByText("https://embed.example.com")).toBeTruthy();
    expect(within(settings).getByText(assistantID)).toBeTruthy();
    expect(settings.querySelector("pre")?.textContent).toBe(integrationSnippet("https://embed.example.com", assistantID));
    expect(integrationSnippet("https://embed.example.com", "a1")).not.toContain("verification");
    expect(integrationSnippet("http://localhost:8787", "a1")).toContain('  verification: "off",\n});');
    expect((screen.getByRole("button", { name: "Turn it on" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Save or discard your changes before you turn it on.")).toBeTruthy();
    openTab("Instructions");
    save();
    await screen.findByText("Saved Docs helper v2. It applies from the next message.");
    const [put] = writes(client, "PUT");
    expect(put?.body).toMatchObject({ access: "noBackend", name: "Docs helper v2" });
    expect(put?.body).not.toHaveProperty("publicAccess");
  });

  it("turns public access on and suspends it again through its own route, after a confirmation", async () => {
    const client = service([assistant({ assistantID, document: publicDocument })]);
    renderWith(client);
    await openListed("Docs helper");
    openTab("Install");
    await screen.findByRole("region", { name: "State" });
    fireEvent.click(screen.getByRole("button", { name: "Turn it on" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("within its spending limits");
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn it on" }));
    await screen.findByText("Docs helper answers visitors now.");
    expect(writes(client, "PUT")).toEqual([
      { method: "PUT", path: `/v1/assistants/${assistantID}/public-access?ifUpdatedAt=2026-01-02T00%3A00%3A00.000Z`, body: { publicAccess: true } },
    ]);
    expect(screen.getByRole("heading", { name: "Live on app.example.com" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Pause it" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Pause it" }));
    await screen.findByText("Docs helper is paused.");
    expect(writes(client, "PUT")[1]).toEqual({ method: "PUT", path: `/v1/assistants/${assistantID}/public-access`, body: { publicAccess: false } });
  });

  it("asks to try again after an unconfirmed result or a refused document, and closes once it is confirmed", async () => {
    const answers: Answer[] = [{ failure: "responseLost" }, json(400, { error: "invalidRequest", issues: [{ path: "publicAccess", message: "publicAccess is set only on an Assistant without a backend" }] })];
    const client = service([assistant({ assistantID, document: publicDocument })], (request) => {
      if (request.method === "PUT") {
        return answers.shift();
      }
      return undefined;
    });
    renderWith(client);
    await openListed("Docs helper");
    openTab("Install");
    await screen.findByRole("region", { name: "State" });
    fireEvent.click(screen.getByRole("button", { name: "Turn it on" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn it on" }));
    expect(await screen.findByText("Docs helper did not change. Try again.")).toBeTruthy();
    expect(within(dialog).getByText("Nothing changed, or the service did not confirm it. Read the message at the foot of the page, then try again.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn it on" }));
    expect(await screen.findByText("The service refused the change: publicAccess is set only on an Assistant without a backend")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn it on" }));
    await screen.findByText("Docs helper answers visitors now.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(client.requests.filter((request) => request.method === "GET" && request.path === `/v1/assistants/${assistantID}`)).toHaveLength(1);
  });

  it("reads the Assistant again after a lost answer, and shows the switch where the service has it", async () => {
    const stored = [assistant({ assistantID, document: publicDocument })];
    const client = service(stored, (request) => {
      if (request.method === "PUT") {
        stored[0] = assistant({ assistantID, document: { ...publicDocument, publicAccess: true }, updatedAt: "2026-01-04T00:00:00.000Z" });
        return { failure: "responseLost" };
      }
      return undefined;
    });
    renderWith(client);
    await openListed("Docs helper");
    openTab("Install");
    await screen.findByRole("region", { name: "State" });
    fireEvent.click(screen.getByRole("button", { name: "Turn it on" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Turn it on" }));
    await screen.findByText("Docs helper answers visitors now.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Pause it" })).toBeTruthy();
  });

  it("closes the confirmation after a conflict, shows the newer version, and asks again before it turns that version on", async () => {
    const stored = [assistant({ assistantID, document: publicDocument })];
    let conflicts = 1;
    const client = service(stored, (request) => {
      if (request.method === "PUT" && conflicts > 0) {
        conflicts -= 1;
        stored[0] = assistant({ assistantID, document: { ...publicDocument, name: "Docs helper v2" }, updatedAt: "2026-01-04T00:00:00.000Z" });
        return json(409, { error: "assistantChanged" });
      }
      return undefined;
    });
    renderWith(client);
    await openListed("Docs helper");
    openTab("Install");
    await screen.findByRole("region", { name: "State" });
    fireEvent.click(screen.getByRole("button", { name: "Turn it on" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Turn it on" }));
    expect(await screen.findByText("Nothing changed: Docs helper was saved by someone else after you opened it. Check this version, then try again.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("heading", { name: "Docs helper v2" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Turn it on" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Turn it on" }));
    await screen.findByText("Docs helper v2 answers visitors now.");
    expect(writes(client, "PUT").map((request) => request.path)).toEqual([
      `/v1/assistants/${assistantID}/public-access?ifUpdatedAt=2026-01-02T00%3A00%3A00.000Z`,
      `/v1/assistants/${assistantID}/public-access?ifUpdatedAt=2026-01-04T00%3A00%3A00.000Z`,
    ]);
  });

  it("says other changes were saved at the same time when a suspension loses its races", async () => {
    const client = service([assistant({ assistantID, document: { ...publicDocument, publicAccess: true } })], (request) => {
      if (request.method === "PUT") {
        return json(409, { error: "assistantChanged" });
      }
      return undefined;
    });
    renderWith(client);
    await openListed("Docs helper");
    openTab("Install");
    await screen.findByRole("region", { name: "State" });
    fireEvent.click(screen.getByRole("button", { name: "Pause it" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Pause it" }));
    expect(await screen.findByText("Nothing changed: other changes to Docs helper were saved at the same time. Try again.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("says the newer version could not be read after a conflict, and closes the confirmation", async () => {
    const client = service([assistant({ assistantID, document: publicDocument })], (request) => {
      if (request.method === "PUT") {
        return json(409, { error: "assistantChanged" });
      }
      if (request.method === "GET" && request.path === `/v1/assistants/${assistantID}`) {
        return { failure: "responseLost" };
      }
      return undefined;
    });
    renderWith(client);
    await openListed("Docs helper");
    openTab("Install");
    await screen.findByRole("region", { name: "State" });
    fireEvent.click(screen.getByRole("button", { name: "Turn it on" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Turn it on" }));
    expect(await screen.findByText("Nothing changed: Docs helper was saved by someone else after you opened it. The Console could not read the newer version: select Refresh, then try again.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the question and the version it asked about when a refresh changes the Assistant behind it", async () => {
    const stored = [assistant({ assistantID, document: publicDocument })];
    const client = service(stored);
    render(
      <RefreshProvider>
        <RoutedConsole client={client} />
      </RefreshProvider>,
    );
    await openListed("Docs helper");
    openTab("Install");
    await screen.findByRole("region", { name: "State" });
    fireEvent.click(screen.getByRole("button", { name: "Turn it on" }));
    stored[0] = assistant({ assistantID, document: { ...publicDocument, publicAccess: true, allowedOrigins: ["https://app.example.com", "https://other.example.com"] }, updatedAt: "2026-01-04T00:00:00.000Z" });
    fireEvent.focus(window);
    await screen.findByRole("button", { name: "Pause it" });
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Let Docs helper answer visitors?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn it on" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writes(client, "PUT")).toEqual([{ method: "PUT", path: `/v1/assistants/${assistantID}/public-access?ifUpdatedAt=2026-01-02T00%3A00%3A00.000Z`, body: { publicAccess: true } }]);
  });

  it("pauses over unsaved and invalid edits, keeps them, and a later save leaves it paused", async () => {
    const client = service([assistant({ assistantID, document: { ...publicDocument, publicAccess: true } })]);
    renderWith(client);
    await openListed("Docs helper");
    change("Name", "");
    save();
    expect(await screen.findByText("Enter a name.")).toBeTruthy();
    openTab("Install");
    fireEvent.click(await screen.findByRole("button", { name: "Pause it" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Pause it" }));
    await screen.findByText("Docs helper is paused.");
    expect((screen.getByRole("button", { name: "Turn it on" }) as HTMLButtonElement).disabled).toBe(true);
    openTab("Instructions");
    expect(screen.getByText("Enter a name.")).toBeTruthy();
    expect((screen.getAllByLabelText(startingWith("Name"))[0] as HTMLInputElement).value).toBe("");
    change("Name", "Docs helper v2");
    save();
    await screen.findByText("Saved Docs helper v2. It applies from the next message.");
    const saved = writes(client, "PUT")[1];
    expect(saved?.path).toBe(`/v1/assistants/${assistantID}?ifUpdatedAt=2026-01-03T00%3A00%3A00.000Z`);
    expect(saved?.body).not.toHaveProperty("publicAccess");
  });

  it("reports a refusal and leaves the switch where it was", async () => {
    const client = service([assistant({ assistantID, document: publicDocument })], (request) => {
      if (request.method === "PUT") {
        return json(403, { error: "forbidden" });
      }
      return undefined;
    });
    renderWith(client);
    await openListed("Docs helper");
    openTab("Install");
    await screen.findByRole("region", { name: "State" });
    fireEvent.click(screen.getByRole("button", { name: "Turn it on" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Turn it on" }));
    expect(await screen.findByText("Your sign-in cannot do this.")).toBeTruthy();
    expect(screen.getByText("Nothing changed, or the service did not confirm it. Read the message at the foot of the page, then try again.")).toBeTruthy();
  });

  it("offers no switch and no script for an Assistant with a backend, and explains the immutable mode", async () => {
    renderWith(service([assistant()]));
    await openListed("Support");
    expect(screen.queryByRole("button", { name: "Appearance" })).toBeNull();
    openTab("Install");
    expect(screen.getByText("This one is for people who sign in")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn it on" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy a1" })).toBeTruthy();
    openTab("Settings");
    expect(screen.getByRole("region", { name: "Who it is for" }).textContent).toContain("People who sign in to your product.");
    expect(refusalMessage({ status: 409, error: "accessModeImmutable" })).toContain("cannot change");
  });
});

describe("an Assistant with a backend and a Browser Key in the Console", () => {
  it("is chosen at creation with its trust boundary, keeps Prompt Variables, and shows its mode read-only once saved", async () => {
    const stored: ReturnType<typeof assistant>[] = [];
    const client = service(stored);
    renderWith(client);
    await screen.findByText("No Assistants yet.");
    await waitFor(() => expect(client.requests.some((request) => request.path === "/v1/models")).toBe(true));
    const button = screen.getByRole("button", { name: "New Assistant" }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("radio", { name: "People who sign in, one history per browser" }));
    const notes = screen.getByRole("region", { name: "Who can read a conversation" });
    expect(notes.textContent).toContain("browserKeyRequired");
    expect(notes.textContent).toContain("proves a browser, not a person");
    expect(field("Images per message").disabled).toBe(false);
    change("Name", "Billing helper");
        change("Instructions", "You help on the {{plan}} plan.");
    save("Create Assistant");
    await screen.findByText("Created Billing helper. Next, give it files in Knowledge.");
    const [created] = writes(client, "POST").map((request) => request.body);
    expect(created).toMatchObject({ access: "browserKey", prompt: { variables: ["plan"] } });
    expect(created).not.toHaveProperty("publicAccess");
    expect(screen.queryByRole("radiogroup", { name: "Who it is for" })).toBeNull();
    openTab("Settings");
    const mode = screen.getByRole("region", { name: "Who it is for" });
    expect(mode.textContent).toContain("People who sign in, one history per browser.");
    expect(mode.textContent).toContain("set at creation and cannot change");
  });
});
