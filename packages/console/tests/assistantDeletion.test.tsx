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
import { OrganizationConsole } from "../src/organizationConsole.js";
import { assistant, document, fakeClient, json, models } from "./fixtures.js";
import type { Answer, FakeClient } from "./fixtures.js";

afterEach(() => {
  cleanup();
});

function service(
  stored: ReturnType<typeof assistant>[],
  onDelete: (request: ManagementRequest) => Answer,
): FakeClient {
  return fakeClient((request) => {
    if (request.path === "/v1/models") {
      return json(200, { models });
    }
    if (request.method === "GET" && request.path === "/v1/assistants") {
      return json(200, { assistants: stored });
    }
    if (request.method === "DELETE") {
      return onDelete(request);
    }
    return json(404, { error: "assistantNotFound" });
  });
}

function removeFrom(
  stored: ReturnType<typeof assistant>[],
  request: ManagementRequest,
): Response {
  const index = stored.findIndex((entry) =>
    request.path.endsWith(entry.assistantID),
  );
  stored.splice(index, 1);
  return new Response(null, { status: 204 });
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

function twoAssistants(): ReturnType<typeof assistant>[] {
  return [
    assistant(),
    assistant({ assistantID: "a2", document: { ...document, name: "Sales" } }),
  ];
}

async function confirmDeletion(): Promise<HTMLElement> {
  const section = await screen.findByRole("region", {
    name: "Delete Assistant",
  });
  fireEvent.click(
    within(section).getByRole("button", { name: "Delete Assistant" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Delete Support?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  return dialog;
}

describe("deleting an Assistant from the Console", () => {
  it("offers no deletion before a new Assistant is saved", async () => {
    renderWith(service([], () => json(500, {})));
    await screen.findByText("No Assistants yet.");
    expect(screen.queryByRole("region", { name: "Delete Assistant" })).toBeNull();
  });

  it("sends nothing when the confirmation is cancelled", async () => {
    const client = service(twoAssistants(), () => json(500, {}));
    renderWith(client);
    const section = await screen.findByRole("region", {
      name: "Delete Assistant",
    });
    fireEvent.click(
      within(section).getByRole("button", { name: "Delete Assistant" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Delete Support?",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(client.requests.filter((request) => request.method === "DELETE")).toEqual([]);
  });

  it("deletes the Assistant after confirmation, drops it from the list and opens the next one", async () => {
    const stored = twoAssistants();
    const client = service(stored, (request) => removeFrom(stored, request));
    renderWith(client);
    await confirmDeletion();
    await screen.findByText("Deleted Support.");
    const list = screen.getByRole("list", { name: "Assistants" });
    await waitFor(() => expect(within(list).queryByText("Support")).toBeNull());
    expect(await screen.findByRole("heading", { name: "Edit Sales" })).toBeTruthy();
    expect(client.requests.filter((request) => request.method === "DELETE")).toEqual([
      { method: "DELETE", path: "/v1/assistants/a1" },
    ]);
  });

  it("takes an Assistant already deleted elsewhere as deleted", async () => {
    renderWith(
      service(twoAssistants(), () => json(404, { error: "assistantNotFound" })),
    );
    await confirmDeletion();
    expect(await screen.findByText("Deleted Support.")).toBeTruthy();
  });

  it("keeps the Assistant and says so when the deletion is refused", async () => {
    renderWith(service(twoAssistants(), () => json(403, { error: "forbidden" })));
    const dialog = await confirmDeletion();
    expect(
      await within(dialog).findByText(
        "The Assistant could not be deleted. Try again.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Edit Support" })).toBeTruthy();
  });
});
