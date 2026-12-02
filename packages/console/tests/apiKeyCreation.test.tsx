import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  tooManyPendingKeys,
  uncertainKeyRequest,
} from "../src/apiKeyCreateForm.js";
import { APIKeysScreen } from "../src/apiKeysScreen.js";
import { formatDateTime } from "../src/formatting.js";
import { createManagementAPI } from "../src/managementAPI.js";
import { apiKey, assistant, document, fakeClient, json } from "./fixtures.js";
import type { Answer } from "./fixtures.js";

afterEach(() => {
  cleanup();
});

const pendingUntil = "2026-12-03T10:00:00.000Z";
const command = "npx @usewisp/embed-server approve k9";
const assistants = [
  assistant(),
  assistant({ assistantID: "a2", document: { ...document, name: "Sales" } }),
];

function requested(overrides: Parameters<typeof apiKey>[0] = {}) {
  return apiKey({
    keyID: "k9",
    name: "web backend",
    createdByMember: "user_ada",
    state: "pending",
    pendingUntil,
    ...overrides,
  });
}

function service(create: (request: ManagementRequest) => Answer) {
  const listed = [apiKey()];
  return fakeClient((request) => {
    if (request.path === "/v1/assistants") {
      return json(200, { assistants });
    }
    if (request.method === "POST") {
      return create(request);
    }
    return json(200, { apiKeys: [...listed] });
  });
}

function posts(client: ReturnType<typeof fakeClient>) {
  return client.requests.filter((request) => request.method === "POST");
}

function lists(client: ReturnType<typeof fakeClient>) {
  return client.requests.filter(
    (request) => request.path === "/v1/api-keys" && request.method === "GET",
  ).length;
}

async function openForm() {
  fireEvent.click(await screen.findByRole("button", { name: "Request key" }));
  return within(screen.getByRole("form", { name: "Request an API key" }));
}

async function sendRequest(name: string) {
  const form = await openForm();
  fireEvent.change(form.getByLabelText("Name"), { target: { value: name } });
  fireEvent.click(form.getByRole("button", { name: "Request key" }));
  return form;
}

describe("requesting an API key in the Console", () => {
  it("sends the name and every Assistant, shows the approve command and no secret, and closes on Done", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const client = service(() => json(202, requested()));
    render(<APIKeysScreen api={createManagementAPI(client)} />);
    const form = await openForm();
    expect(
      form.getByRole("heading", { name: "Request an API key" }),
    ).toBeTruthy();
    fireEvent.change(form.getByLabelText("Name"), {
      target: { value: "  web backend " },
    });
    fireEvent.click(form.getByRole("button", { name: "Request key" }));
    expect(await screen.findByText(command)).toBeTruthy();
    const panel = screen.getByRole("status");
    expect(panel.textContent).toMatch(
      /waits for approval by the person who holds the Organization's enrollment key/,
    );
    expect(panel.textContent).toContain(formatDateTime(pendingUntil));
    expect(panel.textContent).toMatch(/24 hours/);
    expect(panel.textContent).toMatch(/the key's secret goes only to that machine/);
    expect(window.document.body.textContent).not.toMatch(/wek_/);
    expect(
      screen.queryByRole("form", { name: "Request an API key" }),
    ).toBeNull();
    expect(posts(client)).toEqual([
      {
        method: "POST",
        path: "/v1/api-keys",
        body: { name: "web backend", assistantIDs: null },
      },
    ]);
    await waitFor(() => expect(lists(client)).toBe(2));
    const header = screen.getByRole("button", {
      name: "Request key",
    }) as HTMLButtonElement;
    expect(header.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await screen.findByText("Copied");
    expect(writeText).toHaveBeenCalledWith(command);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText(command)).toBeNull();
    expect(header.disabled).toBe(false);
  });

  it("asks to select the command when the clipboard refuses it", async () => {
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn(async () => Promise.reject(new Error("denied"))),
      },
    });
    render(
      <APIKeysScreen
        api={createManagementAPI(service(() => json(202, requested())))}
      />,
    );
    await sendRequest("web backend");
    fireEvent.click(await screen.findByRole("button", { name: "Copy" }));
    expect(await screen.findByText("Select and copy")).toBeTruthy();
  });

  it("groups the reach radios and says when the Assistants cannot be loaded", async () => {
    const client = fakeClient((request) => {
      if (request.path === "/v1/assistants") {
        return json(500, { error: "internal" });
      }
      return json(200, { apiKeys: [apiKey()] });
    });
    render(<APIKeysScreen api={createManagementAPI(client)} />);
    const form = await openForm();
    const radios = form.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((radio) => radio.name)).toEqual(["reach", "reach"]);
    fireEvent.click(form.getByLabelText("Some Assistants"));
    expect(
      await form.findByText(/The Assistants could not be loaded/),
    ).toBeTruthy();
  });

  it("says the Assistants are loading until their list answers", async () => {
    let answer: (response: Response) => void = () => undefined;
    const client = fakeClient((request) => {
      if (request.path === "/v1/assistants") {
        return new Promise<Response>((resolve) => {
          answer = resolve;
        });
      }
      return json(200, { apiKeys: [apiKey()] });
    });
    render(<APIKeysScreen api={createManagementAPI(client)} />);
    const form = await openForm();
    fireEvent.click(form.getByLabelText("Some Assistants"));
    expect(form.getByText("Loading the Assistants…")).toBeTruthy();
    answer(json(200, { assistants }));
    expect(await form.findByLabelText("Sales")).toBeTruthy();
    expect(form.queryByText("Loading the Assistants…")).toBeNull();
  });

  it("limits a request to the chosen Assistants, and checks the name and the choice first", async () => {
    const client = service(() =>
      json(202, requested({ assistantIDs: ["a2"] })),
    );
    render(<APIKeysScreen api={createManagementAPI(client)} />);
    const form = await openForm();
    fireEvent.click(form.getByRole("button", { name: "Request key" }));
    expect(
      form.getByText("Write a name that says where the key is used."),
    ).toBeTruthy();
    fireEvent.change(form.getByRole("textbox"), {
      target: { value: "sales widget" },
    });
    fireEvent.click(form.getByLabelText("Some Assistants"));
    fireEvent.click(form.getByRole("button", { name: "Request key" }));
    expect(form.getByText("Choose at least one Assistant.")).toBeTruthy();
    expect(posts(client)).toEqual([]);
    fireEvent.click(await form.findByLabelText("Sales"));
    fireEvent.click(form.getByRole("button", { name: "Request key" }));
    await screen.findByText(command);
    expect(posts(client)[0]?.body).toEqual({
      name: "sales widget",
      assistantIDs: ["a2"],
    });
  });

  it("explains too many pending keys, and keeps the form", async () => {
    render(
      <APIKeysScreen
        api={createManagementAPI(
          service(() => json(409, { error: "tooManyPendingKeys" })),
        )}
      />,
    );
    const form = await sendRequest("web");
    expect(await form.findByText(tooManyPendingKeys)).toBeTruthy();
    expect(screen.queryByText(/embed-server approve/)).toBeNull();
  });

  it("shows other refusals and the service's issues in the form", async () => {
    let refuse = true;
    const client = service(() => {
      if (refuse) {
        return json(403, { error: "forbidden" });
      }
      return json(400, {
        error: "invalidRequest",
        issues: [{ path: "name", message: "The name is too long." }],
      });
    });
    render(<APIKeysScreen api={createManagementAPI(client)} />);
    const form = await sendRequest("web");
    expect(await form.findByText("Your sign-in cannot do this.")).toBeTruthy();
    refuse = false;
    fireEvent.click(form.getByRole("button", { name: "Request key" }));
    expect(await form.findByText("The name is too long.")).toBeTruthy();
  });

  it("reloads the list and asks to check it when the answer is lost, and Cancel closes the form", async () => {
    const client = service(() => ({ failure: "responseLost" }) as Answer);
    render(<APIKeysScreen api={createManagementAPI(client)} />);
    const form = await sendRequest("web");
    expect(await form.findByText(uncertainKeyRequest)).toBeTruthy();
    await waitFor(() => expect(lists(client)).toBe(2));
    expect(posts(client)).toHaveLength(1);
    fireEvent.click(form.getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("form", { name: "Request an API key" }),
    ).toBeNull();
  });
});
