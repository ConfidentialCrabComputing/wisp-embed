import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import { afterEach, describe, expect, it } from "vitest";
import type { AssistantDocument } from "../src/assistantForm.js";
import { integrationSnippet } from "../src/integrationSettings.js";
import { OrganizationConsole } from "../src/organizationConsole.js";
import { RefreshProvider } from "../src/refresh.js";
import { refusalMessage } from "../src/workspaceMessages.js";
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
    <OrganizationConsole
      serviceURL="https://embed.example.com"
      createClient={() => client}
      route={{ view: "assistants" }}
      navigate={() => undefined}
    />,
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
    expect(screen.queryByLabelText("Without a backend")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "No backend: a static site" }));
    const notes = screen.getByLabelText("Without a backend");
    expect(notes.textContent).toContain("any script that runs on an allowed origin");
    expect(notes.textContent).toContain("nobody can recover");
    expect(field("Enable dictation").disabled).toBe(true);
    expect([field("Images per message").value, field("Documents per message").value]).toEqual(["0", "0"]);
    expect(field("Images per message").disabled).toBe(true);
    expect(field("Assistant tokens per day").placeholder).toBe("Required");
    fireEvent.click(screen.getByRole("radio", { name: "Your backend signs in End Users" }));
    expect([field("Images per message").value, field("Documents per message").value]).not.toEqual(["0", "0"]);
    expect(field("Images per message").disabled).toBe(false);
    fireEvent.click(screen.getByRole("radio", { name: "No backend: a static site" }));
    expect(field("Concurrent document reads").placeholder).toBe("Needed for documents");
    expect(field("Dictation seconds per day").placeholder).toBe("Needed for dictation");
    change("Dictation seconds per day", "600");
    expect(field("Enable dictation").disabled).toBe(false);
    change("Dictation seconds per day", "");
    expect(field("Enable dictation").disabled).toBe(true);
    change("Attachment bytes per day", "5000");
    expect([field("Images per message").value, field("Documents per message").value]).toEqual(["0", "0"]);
    change("Images per message", "3");
    change("Attachment bytes per day", "");
    change("Attachment bytes per day", "6000");
    expect(field("Images per message").value).toBe("3");
    fireEvent.click(screen.getByRole("radio", { name: "Your backend signs in End Users" }));
    expect([field("Images per message").value, field("Documents per message").value]).toEqual(["5", "5"]);
    fireEvent.click(screen.getByRole("radio", { name: "No backend: a static site" }));
    expect([field("Images per message").value, field("Documents per message").value]).toEqual(["0", "0"]);
    change("Attachment bytes per day", "");
    change("Name", "Docs helper");
    change("Model", "fake-model");
    change("Prompt template", "You help on the {{plan}} plan.");
    fireEvent.click(screen.getByRole("button", { name: "Save Assistant" }));
    expect((await screen.findAllByText("An Assistant without a backend needs this budget.")).length).toBe(3);
    expect(screen.getByText("An Assistant without a backend needs at least one allowed origin.")).toBeTruthy();
    expect(screen.getByText("An Assistant without a backend has no Prompt Variables, since no backend fills them: remove {{plan}}.")).toBeTruthy();
    expect(writes(client, "POST")).toEqual([]);
    change("Prompt template", "You help on the docs.");
    change("Assistant tokens per day", "50000");
    change("Assistant tokens per month", "1000000");
    change("Concurrent Turns on the Assistant", "3");
    change("Allowed origins (one per line)", "https://docs.example.com");
    fireEvent.click(screen.getByRole("button", { name: "Save Assistant" }));
    await screen.findByText("Saved Docs helper. The next Turn uses this configuration.");
    expect(writes(client, "POST").map((request) => request.body)).toEqual([
      expect.objectContaining({ access: "noBackend", publicAccess: false, dictation: false, limits: expect.objectContaining({ imagesPerMessage: 0, documentsPerMessage: 0, tokensPerDay: 50000 }) }),
    ]);
    expect(screen.queryByRole("radio", { name: "No backend: a static site" })).toBeNull();
    expect(field("Attachment bytes per day").placeholder).toBe("Needed for attachments");
    change("Attachment bytes per day", "100000000");
    expect(field("Images per message").disabled).toBe(false);
    change("Images per message", "2");
    change("Documents per message", "2");
    fireEvent.click(screen.getByRole("button", { name: "Save Assistant" }));
    expect(await screen.findByText("An Assistant without a backend needs this cap to take documents.")).toBeTruthy();
    change("Concurrent document reads", "2");
    fireEvent.click(screen.getByRole("button", { name: "Save Assistant" }));
    await waitFor(() => expect(writes(client, "PUT")).toHaveLength(1));
    expect(writes(client, "PUT")[0]?.body).toEqual(expect.objectContaining({ limits: expect.objectContaining({ imagesPerMessage: 2, documentsPerMessage: 2, attachmentBytesPerDay: 100_000_000, concurrentDocumentReads: 2 }) }));
    expect(screen.getByText("Set when the Assistant was created. It cannot change.")).toBeTruthy();
    expect(screen.getByText(/Public access is suspended/)).toBeTruthy();
  });

  it("shows the saved mode read-only, the integration settings, and saves edits without the mode switch", async () => {
    const client = service([assistant({ document: publicDocument })]);
    renderWith(client);
    fireEvent.click(await screen.findByText("Docs helper"));
    expect(screen.queryByRole("radiogroup", { name: "Access" })).toBeNull();
    const settings = screen.getByLabelText("Integration settings");
    expect(within(settings).getByText("https://embed.example.com")).toBeTruthy();
    expect(within(settings).getByText("https://app.example.com")).toBeTruthy();
    expect(settings.querySelector("pre")?.textContent).toBe(integrationSnippet("https://embed.example.com", "a1"));
    expect(integrationSnippet("https://embed.example.com", "a1")).not.toContain("verification");
    expect(integrationSnippet("http://localhost:8787", "a1")).toContain('  verification: "off",\n});');
    change("Name", "Docs helper v2");
    expect((screen.getByRole("button", { name: "Turn on public access" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Save or discard your changes before you turn on public access.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save Assistant" }));
    await screen.findByText("Saved Docs helper v2. The next Turn uses this configuration.");
    const [put] = writes(client, "PUT");
    expect(put?.body).toMatchObject({ access: "noBackend", name: "Docs helper v2" });
    expect(put?.body).not.toHaveProperty("publicAccess");
  });

  it("turns public access on and suspends it again through its own route, after a confirmation", async () => {
    const client = service([assistant({ document: publicDocument })]);
    renderWith(client);
    fireEvent.click(await screen.findByText("Docs helper"));
    fireEvent.click(screen.getByRole("button", { name: "Turn on public access" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("start Turns of Docs helper");
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn on public access" }));
    await screen.findByText("Public access of Docs helper is on.");
    expect(writes(client, "PUT")).toEqual([
      { method: "PUT", path: "/v1/assistants/a1/public-access?ifUpdatedAt=2026-01-02T00%3A00%3A00.000Z", body: { publicAccess: true } },
    ]);
    expect(screen.getByText(/Public access is on/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Suspend public access" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Suspend public access" }));
    await screen.findByText("Public access of Docs helper is suspended.");
    expect(writes(client, "PUT")[1]).toEqual({ method: "PUT", path: "/v1/assistants/a1/public-access", body: { publicAccess: false } });
  });

  it("asks to try again after an unconfirmed result or a refused document, and closes once it is confirmed", async () => {
    const answers: Answer[] = [{ failure: "responseLost" }, json(400, { error: "invalidRequest", issues: [{ path: "publicAccess", message: "publicAccess is set only on an Assistant without a backend" }] })];
    const client = service([assistant({ document: publicDocument })], (request) => {
      if (request.method === "PUT") {
        return answers.shift();
      }
      return undefined;
    });
    renderWith(client);
    fireEvent.click(await screen.findByText("Docs helper"));
    fireEvent.click(screen.getByRole("button", { name: "Turn on public access" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn on public access" }));
    expect(await screen.findByText("Public access of Docs helper did not change. Try again.")).toBeTruthy();
    expect(within(dialog).getByText("Public access did not change, or the service did not confirm it. Read the message at the top, then try again.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn on public access" }));
    expect(await screen.findByText("The service refused the change: publicAccess is set only on an Assistant without a backend")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn on public access" }));
    await screen.findByText("Public access of Docs helper is on.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(client.requests.filter((request) => request.method === "GET" && request.path === "/v1/assistants/a1")).toHaveLength(1);
  });

  it("reads the Assistant again after a lost answer, and shows the switch where the service has it", async () => {
    const stored = [assistant({ document: publicDocument })];
    const client = service(stored, (request) => {
      if (request.method === "PUT") {
        stored[0] = assistant({ document: { ...publicDocument, publicAccess: true }, updatedAt: "2026-01-04T00:00:00.000Z" });
        return { failure: "responseLost" };
      }
      return undefined;
    });
    renderWith(client);
    fireEvent.click(await screen.findByText("Docs helper"));
    fireEvent.click(screen.getByRole("button", { name: "Turn on public access" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Turn on public access" }));
    await screen.findByText("Public access of Docs helper is on.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Suspend public access" })).toBeTruthy();
  });

  it("closes the confirmation after a conflict, shows the newer version, and asks again before it turns that version on", async () => {
    const stored = [assistant({ document: publicDocument })];
    let conflicts = 1;
    const client = service(stored, (request) => {
      if (request.method === "PUT" && conflicts > 0) {
        conflicts -= 1;
        stored[0] = assistant({ document: { ...publicDocument, name: "Docs helper v2" }, updatedAt: "2026-01-04T00:00:00.000Z" });
        return json(409, { error: "assistantChanged" });
      }
      return undefined;
    });
    renderWith(client);
    fireEvent.click(await screen.findByText("Docs helper"));
    fireEvent.click(screen.getByRole("button", { name: "Turn on public access" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Turn on public access" }));
    expect(await screen.findByText("Public access did not change: Docs helper changed after you opened it. Check this version, then try again.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("heading", { name: "Edit Docs helper v2" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Turn on public access" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Turn on public access" }));
    await screen.findByText("Public access of Docs helper v2 is on.");
    expect(writes(client, "PUT").map((request) => request.path)).toEqual([
      "/v1/assistants/a1/public-access?ifUpdatedAt=2026-01-02T00%3A00%3A00.000Z",
      "/v1/assistants/a1/public-access?ifUpdatedAt=2026-01-04T00%3A00%3A00.000Z",
    ]);
  });

  it("says other changes were saved at the same time when a suspension loses its races", async () => {
    const client = service([assistant({ document: { ...publicDocument, publicAccess: true } })], (request) => {
      if (request.method === "PUT") {
        return json(409, { error: "assistantChanged" });
      }
      return undefined;
    });
    renderWith(client);
    fireEvent.click(await screen.findByText("Docs helper"));
    fireEvent.click(screen.getByRole("button", { name: "Suspend public access" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Suspend public access" }));
    expect(await screen.findByText("Public access did not change: other changes to Docs helper were saved at the same time. Try again.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("says the newer version could not be read after a conflict, and closes the confirmation", async () => {
    const client = service([assistant({ document: publicDocument })], (request) => {
      if (request.method === "PUT") {
        return json(409, { error: "assistantChanged" });
      }
      if (request.method === "GET" && request.path === "/v1/assistants/a1") {
        return { failure: "responseLost" };
      }
      return undefined;
    });
    renderWith(client);
    fireEvent.click(await screen.findByText("Docs helper"));
    fireEvent.click(screen.getByRole("button", { name: "Turn on public access" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Turn on public access" }));
    expect(await screen.findByText("Public access did not change: Docs helper changed after you opened it. The Console could not read the newer version: select Refresh, then try again.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the question and the version it asked about when a refresh changes the Assistant behind it", async () => {
    const stored = [assistant({ document: publicDocument })];
    const client = service(stored);
    render(
      <RefreshProvider>
        <OrganizationConsole serviceURL="https://embed.example.com" createClient={() => client} route={{ view: "assistants" }} navigate={() => undefined} />
      </RefreshProvider>,
    );
    fireEvent.click(await screen.findByText("Docs helper"));
    fireEvent.click(screen.getByRole("button", { name: "Turn on public access" }));
    stored[0] = assistant({ document: { ...publicDocument, publicAccess: true, allowedOrigins: ["https://other.example.com"] }, updatedAt: "2026-01-04T00:00:00.000Z" });
    fireEvent.focus(window);
    await screen.findByRole("button", { name: "Suspend public access" });
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Turn on public access?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn on public access" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writes(client, "PUT")).toEqual([{ method: "PUT", path: "/v1/assistants/a1/public-access?ifUpdatedAt=2026-01-02T00%3A00%3A00.000Z", body: { publicAccess: true } }]);
  });

  it("suspends public access over unsaved and invalid edits, keeps them, and a later save leaves access suspended", async () => {
    const client = service([assistant({ document: { ...publicDocument, publicAccess: true } })]);
    renderWith(client);
    fireEvent.click(await screen.findByText("Docs helper"));
    change("Name", "");
    fireEvent.click(screen.getByRole("button", { name: "Save Assistant" }));
    expect(await screen.findByText("Enter a name.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Suspend public access" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Suspend public access" }));
    await screen.findByText("Public access of Docs helper is suspended.");
    expect(screen.getByText("Enter a name.")).toBeTruthy();
    expect((screen.getAllByLabelText(startingWith("Name"))[0] as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("button", { name: "Turn on public access" }) as HTMLButtonElement).disabled).toBe(true);
    change("Name", "Docs helper v2");
    fireEvent.click(screen.getByRole("button", { name: "Save Assistant" }));
    await screen.findByText("Saved Docs helper v2. The next Turn uses this configuration.");
    const saved = writes(client, "PUT")[1];
    expect(saved?.path).toBe("/v1/assistants/a1?ifUpdatedAt=2026-01-03T00%3A00%3A00.000Z");
    expect(saved?.body).not.toHaveProperty("publicAccess");
    expect(screen.getByRole("button", { name: "Turn on public access" })).toBeTruthy();
  });

  it("reports a refusal and leaves the switch where it was", async () => {
    const client = service([assistant({ document: publicDocument })], (request) => {
      if (request.method === "PUT") {
        return json(403, { error: "forbidden" });
      }
      return undefined;
    });
    renderWith(client);
    fireEvent.click(await screen.findByText("Docs helper"));
    fireEvent.click(screen.getByRole("button", { name: "Turn on public access" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Turn on public access" }));
    expect(await screen.findByText("Your sign-in cannot do this.")).toBeTruthy();
    expect(screen.getByText("Public access did not change, or the service did not confirm it. Read the message at the top, then try again.")).toBeTruthy();
  });

  it("offers no public access control for an Assistant with a backend, and explains the immutable mode", async () => {
    renderWith(service([assistant()]));
    fireEvent.click(await screen.findByText("Support"));
    expect(screen.getByText("Your backend signs in End Users")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn on public access" })).toBeNull();
    expect(screen.queryByLabelText("Integration settings")).toBeNull();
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
    expect(screen.queryByLabelText("With a Browser Key")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: startingWith("Your backend, and one history per browser") }));
    const notes = screen.getByLabelText("With a Browser Key");
    expect(notes.textContent).toContain("browserKeyRequired");
    expect(notes.textContent).toContain("proves a browser, not a person");
    expect(field("Images per message").disabled).toBe(false);
    change("Name", "Billing helper");
    change("Model", "fake-model");
    change("Prompt template", "You help on the {{plan}} plan.");
    fireEvent.click(screen.getByRole("button", { name: "Save Assistant" }));
    await screen.findByText("Saved Billing helper. The next Turn uses this configuration.");
    const [created] = writes(client, "POST").map((request) => request.body);
    expect(created).toMatchObject({ access: "browserKey", prompt: { variables: ["plan"] } });
    expect(created).not.toHaveProperty("publicAccess");
    expect(screen.queryByRole("radiogroup", { name: "Access" })).toBeNull();
    expect(screen.getByText("Your backend, and one history per browser")).toBeTruthy();
    expect(screen.getByText("Set when the Assistant was created. It cannot change.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn on public access" })).toBeNull();
  });
});

