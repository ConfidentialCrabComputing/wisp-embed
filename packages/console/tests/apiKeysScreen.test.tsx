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
import { lastFullAccessKey } from "../src/apiKeysScreen.js";
import { KeysScreen } from "./keysScreenHost.js";
import { formatDateTime } from "../src/formatting.js";
import type { APIKey } from "../src/managementAPI.js";
import { createManagementAPI } from "../src/managementAPI.js";
import {
  apiKey,
  assistant,
  deferred,
  document,
  fakeClient,
  json,
} from "./fixtures.js";
import type { Answer, FakeClient } from "./fixtures.js";

type Handler = (request: ManagementRequest) => Answer | undefined;

afterEach(() => {
  cleanup();
});

const assistants = [
  assistant(),
  assistant({ assistantID: "a2", document: { ...document, name: "Sales" } }),
];

function keyService(
  keys: APIKey[],
  override: Handler = () => undefined,
): FakeClient {
  return fakeClient((request) => {
    const answer = override(request);
    if (answer) {
      return answer;
    }
    if (request.path === "/v1/assistants") {
      return json(200, { assistants });
    }
    if (request.method === "DELETE") {
      const index = keys.findIndex((key) =>
        request.path.endsWith(`/${key.keyID}`),
      );
      if (index < 0) {
        return json(404, { error: "apiKeyNotFound" });
      }
      keys.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    return json(200, { apiKeys: [...keys] });
  });
}

function renderScreen(client: FakeClient) {
  return render(
    <KeysScreen
      api={createManagementAPI(client)}
      memberName={(userID) => (userID === "user_ada" && "Ada Lovelace") || userID}
    />,
  );
}

function revokes(client: FakeClient): ManagementRequest[] {
  return client.requests.filter((request) => request.method === "DELETE");
}

function revoke(name: string): void {
  fireEvent.click(screen.getByRole("button", { name: `Revoke ${name}` }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));
}

const keys = () => [
  apiKey({ lastUsedAt: "2026-01-05T10:00:00.000Z" }),
  apiKey({ keyID: "k2", name: "Widget", assistantIDs: ["a2", "gone"] }),
];

describe("the API keys screen", () => {
  it("lists name, reach, creator, created and last-used times, with no secret", async () => {
    renderScreen(keyService([...keys(), apiKey({ keyID: "k3", name: "Console", createdByMember: "user_ada" }), apiKey({ keyID: "k4", name: "Gone", createdByMember: "user_left" })]));
    const table = await screen.findByRole("table", { name: "API keys" });
    const rows = within(table).getAllByRole("row");
    expect(within(rows[1] as HTMLElement).getAllByText("Backend")).toHaveLength(2);
    expect(within(rows[3] as HTMLElement).getByText("Ada Lovelace")).toBeTruthy();
    expect(within(rows[4] as HTMLElement).getByText("user_left")).toBeTruthy();
    expect(
      within(rows[1] as HTMLElement).getByText("All Assistants"),
    ).toBeTruthy();
    expect(
      within(rows[1] as HTMLElement).getByText(
        formatDateTime("2026-01-05T10:00:00.000Z"),
      ),
    ).toBeTruthy();
    expect(
      await within(rows[2] as HTMLElement).findByText(
        "Sales, Deleted Assistant",
      ),
    ).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getByText("Never")).toBeTruthy();
    expect(
      within(rows[2] as HTMLElement).getByText(
        formatDateTime("2026-01-01T00:00:00.000Z"),
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/shows a new key's secret once, right after you create it/),
    ).toBeTruthy();
    const buttons = screen
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(buttons).toEqual(["Reload list", "Create key", "Revoke", "Revoke", "Revoke", "Revoke"]);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(window.document.body.textContent).not.toMatch(/wisp_|secret:/i);
  });

  it("shows a lookup state, not Deleted Assistant, while Assistant names load or when they fail", async () => {
    const names = deferred<Response>();
    renderScreen(
      keyService(keys(), (request) => {
        if (request.path === "/v1/assistants") {
          return names.promise;
        }
        return undefined;
      }),
    );
    expect(await screen.findByText("Loading the Assistant name…, Loading the Assistant name…")).toBeTruthy();
    expect(screen.queryByText(/Deleted Assistant/)).toBeNull();
    names.resolve(json(500, {}));
    expect(await screen.findByText("Assistant a2 (name not loaded), Assistant gone (name not loaded)")).toBeTruthy();
    expect(screen.queryByText(/Deleted Assistant/)).toBeNull();
  });

  it("asks before revoking, then re-reads the list after 204", async () => {
    const client = keyService(keys());
    renderScreen(client);
    fireEvent.click(
      await screen.findByRole("button", { name: "Revoke Widget" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(revokes(client)).toEqual([]);
    revoke("Widget");
    expect(await screen.findByText("Revoked Widget.")).toBeTruthy();
    expect(screen.queryByText("Widget")).toBeNull();
    expect(revokes(client).map((request) => request.path)).toEqual([
      "/v1/api-keys/k2",
    ]);
  });

  it("treats 404 apiKeyNotFound as revoked and re-reads the list", async () => {
    const stored = keys();
    const client = keyService(stored, (request) => {
      if (request.method === "DELETE") {
        stored.splice(1, 1);
        return json(404, { error: "apiKeyNotFound" });
      }
      return undefined;
    });
    renderScreen(client);
    await screen.findByText("Widget");
    revoke("Widget");
    expect(await screen.findByText("Revoked Widget.")).toBeTruthy();
    expect(screen.queryByText("Widget")).toBeNull();
  });

  it("explains lastFullAccessKey and keeps the key", async () => {
    const client = keyService(keys(), (request) => {
      if (request.method === "DELETE") {
        return json(409, { error: "lastFullAccessKey" });
      }
      return undefined;
    });
    renderScreen(client);
    await screen.findByTitle("Backend");
    revoke("Backend");
    expect(await screen.findByText(lastFullAccessKey)).toBeTruthy();
    expect(lastFullAccessKey).toContain(
      "Create another key that reaches every Assistant first",
    );
    expect(screen.getByTitle("Backend")).toBeTruthy();
  });

  it("reconciles an unknown revocation with the list: absent is revoked, present is not", async () => {
    const stored = keys();
    const client = keyService(stored, (request) => {
      if (request.method !== "DELETE") {
        return undefined;
      }
      if (request.path.endsWith("/k2")) {
        stored.splice(1, 1);
      }
      return { failure: "responseLost" };
    });
    renderScreen(client);
    await screen.findByText("Widget");
    revoke("Widget");
    expect(await screen.findByText("Revoked Widget.")).toBeTruthy();
    revoke("Backend");
    expect(
      await screen.findByText(
        "We could not confirm the revocation of Backend. The key is still in the list: revoke it again if you want to remove it.",
      ),
    ).toBeTruthy();
    expect(revokes(client)).toHaveLength(2);
  });

  it("says when an unknown revocation cannot be checked, settles it on the next good read, and shows other refusals", async () => {
    let revocations = 0;
    let listFails = false;
    const client = keyService(keys(), (request) => {
      if (request.method === "DELETE") {
        revocations += 1;
        listFails = revocations === 1;
        return (listFails && { failure: "streamBroken" }) || json(403, { error: "forbidden" });
      }
      return (request.path === "/v1/api-keys" && listFails && { failure: "responseLost" }) || undefined;
    });
    renderScreen(client);
    await screen.findByText("Widget");
    revoke("Widget");
    expect(await screen.findByText("We could not confirm whether Widget was revoked, and the list could not be reloaded. Select Reload list to check.")).toBeTruthy();
    expect(screen.getByText("The list could not be refreshed.")).toBeTruthy();
    listFails = false;
    fireEvent.click(screen.getByRole("button", { name: "Reload list" }));
    expect(await screen.findByText(/The key is still in the list: revoke it again/)).toBeTruthy();
    revoke("Widget");
    expect(await screen.findByText("Your sign-in cannot do this.")).toBeTruthy();
  });

  it("ignores a superseded list read when it reconciles an unknown revocation", async () => {
    const stored = keys();
    const stale = deferred<Response>();
    let afterRevoke = false;
    const client = keyService(stored, (request) => {
      if (request.method === "DELETE") {
        stored.splice(1, 1);
        afterRevoke = true;
        return { failure: "responseLost" };
      }
      if (request.path === "/v1/api-keys" && afterRevoke) {
        afterRevoke = false;
        return stale.promise;
      }
      return undefined;
    });
    renderScreen(client);
    await screen.findByText("Widget");
    revoke("Widget");
    await waitFor(() => expect(client.requests.filter((request) => request.path === "/v1/api-keys")).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Reload list" }));
    await waitFor(() => expect(screen.queryByText("Widget")).toBeNull());
    stale.resolve(json(200, { apiKeys: keys() }));
    expect(await screen.findByText("Revoked Widget.")).toBeTruthy();
    expect(screen.queryByText(/still in the list/)).toBeNull();
    expect(screen.queryByText("Widget")).toBeNull();
  });

  it("says when the keys cannot be loaded, and drops results after unmount", async () => {
    let refuse = true;
    renderScreen(keyService(keys(), () => (refuse && json(403, { error: "forbidden" })) || undefined));
    expect(await screen.findByText("The keys could not be loaded.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Your sign-in cannot do this.");
    refuse = false;
    fireEvent.click(screen.getByRole("button", { name: "Reload list" }));
    expect(await screen.findByText("Widget")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    cleanup();
    const pending = deferred<Response>();
    const client = keyService(keys(), (request) => {
      if (request.method === "DELETE") {
        return pending.promise;
      }
      return undefined;
    });
    const view = renderScreen(client);
    await screen.findByText("Widget");
    revoke("Widget");
    view.unmount();
    pending.resolve(new Response(null, { status: 204 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(
      client.requests.filter((request) => request.path === "/v1/api-keys"),
    ).toHaveLength(1);
  });
});
