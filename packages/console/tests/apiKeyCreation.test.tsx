import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import { afterEach, describe, expect, it, vi } from "vitest";
import { memberKeyCreationDisabled, uncertainKeyCreation } from "../src/apiKeyCreateForm.js";
import { APIKeysScreen } from "../src/apiKeysScreen.js";
import { createManagementAPI } from "../src/managementAPI.js";
import { apiKey, assistant, document, fakeClient, json } from "./fixtures.js";
import type { Answer } from "./fixtures.js";

afterEach(() => {
  cleanup();
});

const secret = "wek_AAAAAAAAAAAAAAAAAAAAAA_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const assistants = [assistant(), assistant({ assistantID: "a2", document: { ...document, name: "Sales" } })];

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
  return client.requests.filter((request) => request.path === "/v1/api-keys" && request.method === "GET").length;
}

async function openForm() {
  fireEvent.click(await screen.findByRole("button", { name: "Create key" }));
  return within(screen.getByRole("form", { name: "New API key" }));
}

describe("creating an API key in the Console", () => {
  it("sends the name and every Assistant, shows the secret once with Copy, and hides it on Done", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const client = service(() => json(201, { ...apiKey({ keyID: "k9", name: "web backend", createdByMember: "user_ada" }), key: secret }));
    render(<APIKeysScreen api={createManagementAPI(client)} />);
    const form = await openForm();
    fireEvent.change(form.getByLabelText("Name"), { target: { value: "  web backend " } });
    fireEvent.click(form.getByRole("button", { name: "Create key" }));
    expect(await screen.findByText(secret)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/does not show it again/);
    expect(screen.queryByRole("form", { name: "New API key" })).toBeNull();
    expect(posts(client)).toEqual([{ method: "POST", path: "/v1/api-keys", body: { name: "web backend", assistantIDs: null } }]);
    await waitFor(() => expect(lists(client)).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await screen.findByText("Copied");
    expect(writeText).toHaveBeenCalledWith(secret);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText(secret)).toBeNull();
  });

  it("limits a key to the chosen Assistants, and checks the name and the choice first", async () => {
    const client = service(() => json(201, { ...apiKey({ keyID: "k9", assistantIDs: ["a2"] }), key: secret }));
    render(<APIKeysScreen api={createManagementAPI(client)} />);
    const form = await openForm();
    fireEvent.click(form.getByRole("button", { name: "Create key" }));
    expect(form.getByText("Write a name that says where the key is used.")).toBeTruthy();
    fireEvent.change(form.getByRole("textbox"), { target: { value: "sales widget" } });
    fireEvent.click(form.getByLabelText("Some Assistants"));
    fireEvent.click(form.getByRole("button", { name: "Create key" }));
    expect(form.getByText("Choose at least one Assistant.")).toBeTruthy();
    expect(posts(client)).toEqual([]);
    fireEvent.click(await form.findByLabelText("Sales"));
    fireEvent.click(form.getByRole("button", { name: "Create key" }));
    await screen.findByText(secret);
    expect(posts(client)[0]?.body).toEqual({ name: "sales widget", assistantIDs: ["a2"] });
  });

  it("explains a backend that turned Console creation off, and keeps the form", async () => {
    const client = service(() => json(403, { error: "memberKeyCreationDisabled" }));
    render(<APIKeysScreen api={createManagementAPI(client)} />);
    const form = await openForm();
    fireEvent.change(form.getByLabelText("Name"), { target: { value: "web" } });
    fireEvent.click(form.getByRole("button", { name: "Create key" }));
    expect(await form.findByText(memberKeyCreationDisabled)).toBeTruthy();
    expect(screen.queryByText(/wek_/)).toBeNull();
  });

  it("reloads the list and asks to check it when the answer is lost, and Cancel closes the form", async () => {
    const client = service(() => ({ failure: "responseLost" }) as Answer);
    render(<APIKeysScreen api={createManagementAPI(client)} />);
    const form = await openForm();
    fireEvent.change(form.getByLabelText("Name"), { target: { value: "web" } });
    fireEvent.click(form.getByRole("button", { name: "Create key" }));
    expect(await form.findByText(uncertainKeyCreation)).toBeTruthy();
    await waitFor(() => expect(lists(client)).toBe(2));
    expect(posts(client)).toHaveLength(1);
    fireEvent.click(form.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("form", { name: "New API key" })).toBeNull();
  });
});
