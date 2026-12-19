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
import { refusalMessage, uncertainPublicAccess } from "../src/workspaceMessages.js";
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
    expect(screen.getByText("Save or discard your changes first.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save Assistant" }));
    await screen.findByText("Saved Docs helper v2. The next Turn uses this configuration.");
    const [put] = writes(client, "PUT");
    expect(put?.body).toMatchObject({ access: "noBackend", name: "Docs helper v2" });
    expect(put?.body).not.toHaveProperty("publicAccess");
  });

  it("turns public access on and suspends it again from the stored version, after a confirmation", async () => {
    const client = service([assistant({ document: publicDocument })]);
    renderWith(client);
    fireEvent.click(await screen.findByText("Docs helper"));
    fireEvent.click(screen.getByRole("button", { name: "Turn on public access" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("start Turns of Docs helper");
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn on public access" }));
    await screen.findByText("Public access of Docs helper is on.");
    expect(writes(client, "PUT")).toEqual([
      { method: "PUT", path: "/v1/assistants/a1?ifUpdatedAt=2026-01-02T00%3A00%3A00.000Z", body: { ...publicDocument, publicAccess: true } },
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Suspend public access" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Suspend public access" }));
    await screen.findByText("Public access of Docs helper is suspended.");
    expect(writes(client, "PUT")[1]?.path).toBe("/v1/assistants/a1?ifUpdatedAt=2026-01-03T00%3A00%3A00.000Z");
  });

  it("reads the Assistant again after a conflict or an unconfirmed result, and says when the switch did not move", async () => {
    let answer: Answer | undefined = json(409, { error: "assistantChanged" });
    const stored = [assistant({ document: publicDocument })];
    const client = service(stored, (request) => {
      if (request.method !== "PUT" || !answer) {
        return undefined;
      }
      const sent = answer;
      answer = undefined;
      return sent;
    });
    renderWith(client);
    fireEvent.click(await screen.findByText("Docs helper"));
    fireEvent.click(screen.getByRole("button", { name: "Turn on public access" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Turn on public access" }));
    expect(await screen.findByText("The change was not confirmed. Check the state above and the message at the top, then try again.")).toBeTruthy();
    expect(client.requests.filter((request) => request.method === "GET" && request.path === "/v1/assistants/a1")).toHaveLength(1);
    stored[0] = assistant({ document: { ...publicDocument, publicAccess: true }, updatedAt: "2026-01-04T00:00:00.000Z" });
    answer = { failure: "responseLost" };
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Turn on public access" }));
    await screen.findByText("Public access of Docs helper is on.");
  });

  it("says the result is unknown when the answer and the read again are both lost, and lists the issues of a refused document", async () => {
    let lost = true;
    const client = service([assistant({ document: publicDocument })], (request) => {
      if (request.method === "PUT" && lost) {
        return { failure: "responseLost" };
      }
      if (request.method === "PUT") {
        return json(400, { error: "invalidRequest", issues: [{ path: "model", message: "The model left the catalogue." }] });
      }
      if (request.method === "GET" && request.path === "/v1/assistants/a1" && lost) {
        return { failure: "channelFailed" };
      }
      return undefined;
    });
    renderWith(client);
    fireEvent.click(await screen.findByText("Docs helper"));
    fireEvent.click(screen.getByRole("button", { name: "Turn on public access" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Turn on public access" }));
    expect(await screen.findByText(uncertainPublicAccess)).toBeTruthy();
    lost = false;
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Turn on public access" }));
    expect(await screen.findByText("The service refused the change: The model left the catalogue.")).toBeTruthy();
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
    expect(screen.getByText("The change was not confirmed. Check the state above and the message at the top, then try again.")).toBeTruthy();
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
