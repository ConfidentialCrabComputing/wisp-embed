import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrganizationConsole } from "../src/organizationConsole.js";
import { formatDateTime } from "../src/formatting.js";
import {
  refusalMessage,
  uncertainCreate,
  uncertainSave,
  unlistedAfterUncertainCreate,
  unreadableAfterUncertainSave,
} from "../src/workspaceMessages.js";
import { chooseModel, openListed, openTab, RoutedConsole, save, saveButton } from "./assistantPages.js";
import { assistant, document, fakeClient, json, models } from "./fixtures.js";
import type { Answer, FakeClient } from "./fixtures.js";

afterEach(() => {
  cleanup();
});

type Handler = (request: ManagementRequest) => Answer | undefined;

function service(
  stored: ReturnType<typeof assistant>[],
  override: Handler = () => undefined,
): FakeClient {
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
      const found = stored.find((entry) =>
        request.path.endsWith(entry.assistantID),
      );
      if (!found) {
        return json(404, { error: "assistantNotFound" });
      }
      return json(200, found);
    }
    if (request.method === "POST") {
      const created = assistant({
        assistantID: `a${stored.length + 1}`,
        document: request.body as typeof document,
      });
      stored.push(created);
      return json(201, created);
    }
    const index = stored.findIndex((entry) =>
      request.path.split("?")[0]?.endsWith(entry.assistantID),
    );
    const replaced = assistant({
      ...stored[index],
      document: request.body as typeof document,
      modelWithdrawal: null,
    });
    stored[index] = replaced;
    return json(200, replaced);
  });
}

function renderWith(client: FakeClient) {
  return render(
    <RoutedConsole client={client} />,
  );
}

function change(label: string, value: string): void {
  // The first match is the Assistant's own field: a Client Tool repeats Name.
  fireEvent.change(screen.getAllByLabelText(label)[0] as HTMLElement, {
    target: { value },
  });
}

function toolField(tool: number, label: string): HTMLElement {
  const tools = screen.getByLabelText("Client Tools");
  return within(tools).getAllByLabelText(label)[tool - 1] as HTMLElement;
}

function changeTool(tool: number, label: string, value: string): void {
  fireEvent.change(toolField(tool, label), { target: { value } });
}

async function openNewAssistant(): Promise<void> {
  const button = screen.getByRole("button", {
    name: "New Assistant",
  }) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
}

function writes(client: FakeClient, method: string): ManagementRequest[] {
  return client.requests.filter((request) => request.method === method);
}

describe("the Organization workspace", () => {
  it("lists Assistants by name and opens the first one", async () => {
    renderWith(
      service([
        assistant(),
        assistant({
          assistantID: "a2",
          document: { ...document, name: "Sales", model: "gone-model" },
        }),
      ]),
    );
    const list = await screen.findByRole("list", { name: "Assistants" });
    expect(await within(list).findByText("Support")).toBeTruthy();
    expect(within(list).getByText("Sales")).toBeTruthy();
    await waitFor(() =>
      expect(
        within(list)
          .getByRole("button", { name: "Support" })
          .getAttribute("aria-current"),
      ).toBe("true"),
    );
  });

  it("says when there is no Assistant yet", async () => {
    renderWith(service([]));
    expect(await screen.findByText("No Assistants yet.")).toBeTruthy();
    expect(screen.getByText("Create your first Assistant")).toBeTruthy();
  });

  it("creates an Assistant from every field with one POST", async () => {
    const stored: ReturnType<typeof assistant>[] = [];
    const client = service(stored);
    renderWith(client);
    await screen.findByText("No Assistants yet.");
    await waitFor(() =>
      expect(
        client.requests.some((request) => request.path === "/v1/models"),
      ).toBe(true),
    );
    await openNewAssistant();
    change("Name", "Billing");
    chooseModel("Fake Other");
    change("Instructions", "Answer for {{plan}} and {{accountName}}.");
    expect(screen.getByLabelText("Prompt Variables").textContent).toBe(
      "Your server fills in: plan, accountName.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Add Client Tool" }));
    changeTool(1, "Name", "refund");
    changeTool(1, "Description", "Refunds a payment");
    changeTool(
      1,
      "Parameters (JSON Schema)",
      '{"type":"object","properties":{"amount":{"type":"number"}}}',
    );
    changeTool(1, "Timeout (seconds)", "45");
    fireEvent.click(screen.getByRole("button", { name: "Add Client Tool" }));
    fireEvent.click(
      screen.getAllByRole("button", { name: "Remove tool" })[1] as HTMLElement,
    );
    change("Tokens per person per day", "5000");
    change("Answers at the same time, per person", "3");
    change("Largest image", "3");
    change("Images per message", "0");
    change("Largest document", "4");
    change("Documents per message", "3");
    change("Delete a conversation after", "2");
    change(
      "Allowed addresses, one per line",
      "https://app.example.com\nhttp://localhost:5173",
    );
    fireEvent.click(screen.getByLabelText("Let people speak instead of typing"));
    save("Create Assistant");
    expect(
      await screen.findByText(
        "Created Billing. Next, give it files in Knowledge.",
      ),
    ).toBeTruthy();
    expect(writes(client, "POST").map((request) => request.body)).toEqual([
      {
        name: "Billing",
        prompt: {
          template: "Answer for {{plan}} and {{accountName}}.",
          variables: ["plan", "accountName"],
        },
        model: "fake-other",
        clientTools: [
          {
            name: "refund",
            description: "Refunds a payment",
            parameters: {
              type: "object",
              properties: { amount: { type: "number" } },
            },
            timeoutSeconds: 45,
          },
        ],
        limits: {
          tokensPerEndUserPerDay: 5000,
          concurrentTurnsPerEndUser: 3,
          imageBytes: 3 * 1024 * 1024,
          imagesPerMessage: 0,
          documentBytes: 4 * 1024 * 1024,
          documentsPerMessage: 3,
        },
        retentionMinutes: 120,
        allowedOrigins: ["https://app.example.com", "http://localhost:5173"],
        dictation: true,
      },
    ]);
    expect(
      await screen.findByRole("heading", { name: "Billing" }),
    ).toBeTruthy();
  });

  it("edits an Assistant and replaces the whole document with one PUT", async () => {
    const client = service([assistant()]);
    renderWith(client);
    await openListed("Support");
    change("Name", "Support v2");
    save();
    await screen.findByText(
      "Saved Support v2. It applies from the next message.",
    );
    expect(writes(client, "PUT")).toEqual([
      {
        method: "PUT",
        path: "/v1/assistants/a1?ifUpdatedAt=2026-01-02T00%3A00%3A00.000Z",
        body: { ...document, name: "Support v2" },
      },
    ]);
  });

  it("offers realtime dictation only with dictation on, says what it opts into, and saves it", async () => {
    const client = service([assistant({ document: { ...document, dictation: false } })]);
    renderWith(client);
    await openListed("Support");
    openTab("Settings");
    expect(screen.queryByLabelText("Show the words while they speak")).toBeNull();
    fireEvent.click(screen.getByLabelText("Let people speak instead of typing"));
    expect(
      screen.getByText(
        "Works in English, Russian, German, French, Spanish, and Japanese. Audio goes through Tinfoil's router, which wisp-proxy attests, to a model enclave that wisp-proxy does not attest. Once the service accepts a realtime dictation, it does not fall back to a clip.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Show the words while they speak"));
    fireEvent.click(screen.getByLabelText("Let people speak instead of typing"));
    fireEvent.click(screen.getByLabelText("Let people speak instead of typing"));
    const realtime = screen.getByLabelText("Show the words while they speak") as HTMLInputElement;
    expect(realtime.checked).toBe(false);
    expect(window.document.getElementById(realtime.getAttribute("aria-describedby") ?? "")?.textContent).toContain("does not attest");
    fireEvent.click(realtime);
    save();
    await screen.findByText(
      "Saved Support. It applies from the next message.",
    );
    expect(writes(client, "PUT").map((request) => request.body)).toEqual([
      { ...document, dictation: true, realtimeDictation: true },
    ]);
  });

  it("keeps the saved realtime dictation when dictation is unchecked and checked again", async () => {
    const client = service([assistant({ document: { ...document, dictation: true, realtimeDictation: true } })]);
    renderWith(client);
    await openListed("Support");
    openTab("Settings");
    fireEvent.click(screen.getByLabelText("Let people speak instead of typing"));
    fireEvent.click(screen.getByLabelText("Let people speak instead of typing"));
    expect((screen.getByLabelText("Show the words while they speak") as HTMLInputElement).checked).toBe(true);
  });

  it("still says why nothing was saved when the newer version cannot be read", async () => {
    const client = service([assistant()], (request) => {
      if (request.method === "PUT") {
        return json(409, { error: "assistantChanged" });
      }
      if (request.method === "GET" && request.path === "/v1/assistants/a1") {
        return json(503, { error: "serviceUnavailable" });
      }
      return undefined;
    });
    renderWith(client);
    await openListed("Support");
    change("Name", "Support v2");
    save();
    expect(
      await screen.findByText(
        "Not saved: Support changed after you opened it. The Console could not read the newer version. Your changes are still here: select Refresh, then save again.",
      ),
    ).toBeTruthy();
  });

  it("saves nothing over a newer version, keeps the draft, and replaces it only on a second Save", async () => {
    const newer = assistant({
      updatedAt: "2026-01-03T00:00:00.000Z",
      document: { ...document, dictation: false },
    });
    const stored = [assistant()];
    let conflicts = 0;
    const client = service(stored, (request) => {
      if (request.method === "PUT" && conflicts === 0) {
        conflicts += 1;
        stored[0] = newer;
        return json(409, { error: "assistantChanged" });
      }
      return undefined;
    });
    renderWith(client);
    await openListed("Support");
    change("Name", "Support v2");
    save();
    expect(
      await screen.findByText(
        "Not saved: Support changed after you opened it. Your changes are still here. Save again to replace the newer version, or discard them to see it.",
      ),
    ).toBeTruthy();
    expect(
      (screen.getAllByLabelText("Name")[0] as HTMLInputElement).value,
    ).toBe("Support v2");
    save();
    await screen.findByText(
      "Saved Support v2. It applies from the next message.",
    );
    expect(writes(client, "PUT").map((write) => write.path)).toEqual([
      "/v1/assistants/a1?ifUpdatedAt=2026-01-02T00%3A00%3A00.000Z",
      "/v1/assistants/a1?ifUpdatedAt=2026-01-03T00%3A00%3A00.000Z",
    ]);
  });

  it("shows local validation errors and sends nothing", async () => {
    const client = service([assistant()]);
    renderWith(client);
    await openListed("Support");
    openTab("Settings");
    changeTool(1, "Parameters (JSON Schema)", "{");
    changeTool(1, "Timeout (seconds)", "121");
    change("Delete a conversation after", "0");
    openTab("Instructions");
    change("Name", "");
    save();
    expect(await screen.findByText("Enter a name.")).toBeTruthy();
    expect(screen.getByText("Correct what is marked in red in Instructions and Settings, then save again.")).toBeTruthy();
    openTab("Settings");
    expect(screen.getByText("The parameters are not valid JSON.")).toBeTruthy();
    expect(screen.getByText("Enter a whole number, 1 to 120.")).toBeTruthy();
    expect(screen.getByText("Keep them for 15 minutes or more.")).toBeTruthy();
    expect(writes(client, "PUT")).toEqual([]);
  });

  it("maps service issues to their fields", async () => {
    const issues = [
      {
        path: "clientTools.0.parameters",
        message: "The parameters use what this service does not check",
      },
      {
        path: "allowedOrigins.0",
        message: "An origin is written exactly as https://host[:port]",
      },
      {
        path: "prompt.template",
        message: "A slot is written {{variableName}}",
      },
      { path: "unexpected", message: "Something else is wrong" },
    ];
    renderWith(
      service(
        [assistant()],
        (request) =>
          (request.method === "PUT" &&
            json(400, { error: "invalidRequest", issues })) ||
          undefined,
      ),
    );
    await openListed("Support");
    change("Instructions", "Edited.");
    save();
    expect(await screen.findByText("A slot is written {{variableName}}")).toBeTruthy();
    expect(screen.getByText("Something else is wrong")).toBeTruthy();
    openTab("Settings");
    expect(screen.getByText("The parameters use what this service does not check")).toBeTruthy();
    expect(screen.getByText("An origin is written exactly as https://host[:port]")).toBeTruthy();
  });

  it("ties a field error to its field, and drops it when the next save is refused for another reason", async () => {
    let saves = 0;
    renderWith(
      service([assistant()], (request) => {
        if (request.method !== "PUT") {
          return undefined;
        }
        saves += 1;
        if (saves === 1) {
          return json(400, {
            error: "invalidRequest",
            issues: [{ path: "name", message: "Name refused" }],
          });
        }
        return json(503, { error: "memberAuthUnavailable" });
      }),
    );
    await openListed("Support");
    change("Instructions", "Edited.");
    save();
    expect(await screen.findByText("Name refused")).toBeTruthy();
    const name = screen.getByLabelText(/Name refused/) as HTMLInputElement;
    expect(name.value).toBe("Support");
    fireEvent.change(name, { target: { value: "Support desk" } });
    save();
    expect(
      await screen.findByText(
        refusalMessage({ status: 503, error: "memberAuthUnavailable" }),
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Name refused")).toBeNull();
  });

  it("explains a create of unknown outcome, re-reads the list and never posts again by itself", async () => {
    const stored: ReturnType<typeof assistant>[] = [];
    const client = service(stored, (request) => {
      if (request.method === "POST") {
        stored.push(assistant({ document: request.body as typeof document }));
        return { failure: "responseLost" };
      }
      return undefined;
    });
    renderWith(client);
    await screen.findByText("No Assistants yet.");
    await openNewAssistant();
    change("Name", "Maybe");
    change("Instructions", "Answer briefly.");
    save("Create Assistant");
    expect(await screen.findByText(uncertainCreate)).toBeTruthy();
    expect(
      await within(screen.getByRole("list", { name: "Assistants" })).findByText(
        "Maybe",
      ),
    ).toBeTruthy();
    expect(writes(client, "POST")).toHaveLength(1);
    expect(saveButton("Create Assistant").disabled).toBe(true);
    expect(
      client.requests.filter(
        (request) =>
          request.method === "GET" && request.path === "/v1/assistants",
      ),
    ).toHaveLength(2);
  });

  it("re-reads the Assistant after a save of unknown outcome before another save", async () => {
    const stored = [assistant()];
    const client = service(stored, (request) => {
      if (request.method === "PUT") {
        stored[0] = assistant({
          document: { ...document, name: "Saved anyway" },
        });
        return { failure: "streamBroken" };
      }
      return undefined;
    });
    renderWith(client);
    await openListed("Support");
    change("Name", "Changed");
    save();
    expect(await screen.findByText(uncertainSave)).toBeTruthy();
    expect(
      (
        screen.getAllByLabelText(
          "Name",
        )[0] as HTMLInputElement as HTMLInputElement
      ).value,
    ).toBe("Saved anyway");
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    change("Name", "Changed again");
    expect(saveButton().disabled).toBe(false);
    expect(writes(client, "PUT")).toHaveLength(1);
  });

  it("blocks saving when the Assistant cannot be re-read after an uncertain save", async () => {
    const client = service([assistant()], (request) => {
      if (request.method === "PUT") {
        return { failure: "requestRejected" };
      }
      if (request.method === "GET" && request.path === "/v1/assistants/a1") {
        return { failure: "responseLost" };
      }
      return undefined;
    });
    renderWith(client);
    await openListed("Support");
    change("Instructions", "Edited.");
    save();
    expect(await screen.findByText(unreadableAfterUncertainSave)).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    confirm.mockRestore();
    change("Instructions", "Edited again.");
    expect(saveButton().disabled).toBe(false);
  });

  it("shows the withdrawn model and the stored replacement, and saving clears the notice", async () => {
    const withdrawn = assistant({
      document: { ...document, model: "fake-other" },
      modelWithdrawal: {
        previousModelID: "retired-model",
        movedAt: "2026-03-01T10:00:00.000Z",
      },
    });
    renderWith(service([withdrawn]));
    await openListed("Support");
    const notice = await screen.findByText(/retired-model was withdrawn/);
    expect(notice.textContent).toContain("This Assistant now uses Fake Other.");
    expect(notice.textContent).toContain(
      formatDateTime("2026-03-01T10:00:00.000Z"),
    );
    expect(notice.textContent).not.toContain("Fake Model");
    fireEvent.click(screen.getByRole("button", { name: "Keep Fake Other" }));
    await screen.findByText(/^Saved Support/);
    expect(screen.queryByText(/retired-model was withdrawn/)).toBeNull();
  });

  it("reports refusals while loading and saving", async () => {
    renderWith(
      service(
        [],
        (request) =>
          (request.path === "/v1/assistants" &&
            json(401, { error: "unauthenticated" })) ||
          undefined,
      ),
    );
    expect(
      await screen.findByText(
        refusalMessage({ status: 401, error: "unauthenticated" }),
      ),
    ).toBeTruthy();
    cleanup();
    renderWith(
      service(
        [],
        (request) =>
          (request.path === "/v1/models" &&
            ({ failure: "responseLost" } as const)) ||
          undefined,
      ),
    );
    expect(
      await screen.findByText(
        "The service did not confirm the result. Try again.",
      ),
    ).toBeTruthy();
    cleanup();
    renderWith(
      service(
        [assistant()],
        (request) =>
          (request.method === "PUT" &&
            json(503, { error: "memberAuthUnavailable" })) ||
          undefined,
      ),
    );
    await openListed("Support");
    change("Instructions", "Edited.");
    save();
    expect(
      await screen.findByText(
        refusalMessage({ status: 503, error: "memberAuthUnavailable" }),
      ),
    ).toBeTruthy();
    expect(refusalMessage({ status: 418, error: "teapot" })).toBe(
      "The service refused the request (teapot).",
    );
  });

  it("closes its client and ignores late results once unmounted", async () => {
    let finish: (response: Response) => void = () => undefined;
    const client = service([], (request) => {
      if (request.path === "/v1/assistants") {
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      return undefined;
    });
    const view = renderWith(client);
    await waitFor(() => expect(client.requests).toHaveLength(3));
    view.unmount();
    expect(client.closed()).toBe(true);
    finish(json(200, { assistants: [assistant()] }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(client.requests).toHaveLength(3);
  });

  it("shows no false notice when React mounts it twice in strict mode", async () => {
    const clients: FakeClient[] = [];
    render(
      <StrictMode>
        <OrganizationConsole
          serviceURL="https://embed.example.com"
          route={{ view: "assistants" }}
          navigate={() => undefined}
          createClient={() => {
            const client = fakeClient(async (request) => {
              await new Promise((resolve) => setTimeout(resolve, 5));
              if (client.closed()) {
                throw new DOMException("The channel was closed.", "AbortError");
              }
              if (request.path === "/v1/models") {
                return json(200, { models });
              }
              return json(200, { assistants: [assistant()] });
            });
            clients.push(client);
            return client;
          }}
        />
      </StrictMode>,
    );
    expect(await screen.findByText("Support")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("status")).toBeNull();
    expect(clients.map((client) => client.closed())).toEqual([true, false]);
  });

  it("keeps what the user typed while a save was refused for invalid fields", async () => {
    let answer: (response: Response) => void = () => undefined;
    renderWith(
      service([assistant()], (request) => {
        if (request.method === "PUT") {
          return new Promise<Response>((resolve) => {
            answer = resolve;
          });
        }
        return undefined;
      }),
    );
    await openListed("Support");
    change("Instructions", "Edited.");
    save();
    change("Instructions", "Typed during the save");
    answer(
      json(400, {
        error: "invalidRequest",
        issues: [{ path: "name", message: "Name refused" }],
      }),
    );
    expect(await screen.findByText("Name refused")).toBeTruthy();
    expect(
      (screen.getByLabelText("Instructions") as HTMLTextAreaElement).value,
    ).toBe("Typed during the save");
  });

  it("drops Client Tool errors when a tool is removed, so they never land on another tool", async () => {
    const twoTools = assistant({
      document: {
        ...document,
        clientTools: [
          ...document.clientTools,
          {
            ...document.clientTools[0],
            name: "second",
          } as (typeof document.clientTools)[number],
        ],
      },
    });
    renderWith(service([twoTools]));
    await openListed("Support");
    openTab("Settings");
    changeTool(1, "Parameters (JSON Schema)", "{");
    save();
    expect(
      await screen.findByText("The parameters are not valid JSON."),
    ).toBeTruthy();
    fireEvent.click(
      screen.getAllByRole("button", { name: "Remove tool" })[0] as HTMLElement,
    );
    expect(screen.queryByText("The parameters are not valid JSON.")).toBeNull();
    expect((toolField(1, "Name") as HTMLInputElement).value).toBe("second");
  });

  it("loads the model catalogue again when New Assistant is chosen after it failed", async () => {
    let attempts = 0;
    renderWith(
      service([], (request) => {
        if (request.path === "/v1/models") {
          attempts += 1;
          if (attempts === 1) {
            return json(503, { error: "memberAuthUnavailable" });
          }
        }
        return undefined;
      }),
    );
    await screen.findByText("No Assistants yet.");
    await waitFor(() => expect(attempts).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "New Assistant" }));
    expect(
      await screen.findByRole("heading", { name: "New Assistant" }),
    ).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Model" }).textContent).toBe("Fake Model");
    expect(attempts).toBe(2);
  });

  it("opens no draft while the model catalogue stays unavailable", async () => {
    renderWith(
      service(
        [],
        (request) =>
          (request.path === "/v1/models" &&
            json(503, { error: "memberAuthUnavailable" })) ||
          undefined,
      ),
    );
    await screen.findByText("No Assistants yet.");
    fireEvent.click(screen.getByRole("button", { name: "New Assistant" }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.queryByRole("heading", { name: "New Assistant" })).toBeNull();
  });

  it("says so when the list cannot be reloaded after an uncertain create", async () => {
    let failed = false;
    const client = service([], (request) => {
      if (request.method === "POST") {
        failed = true;
        return { failure: "responseLost" };
      }
      if (failed && request.path === "/v1/assistants") {
        return { failure: "channelFailed" };
      }
      return undefined;
    });
    renderWith(client);
    await screen.findByText("No Assistants yet.");
    await openNewAssistant();
    change("Name", "Maybe");
    change("Instructions", "Answer briefly.");
    save("Create Assistant");
    expect(await screen.findByText(unlistedAfterUncertainCreate)).toBeTruthy();
    expect(writes(client, "POST")).toHaveLength(1);
  });

  it("never lets an older list response replace a newer one", async () => {
    let first: (response: Response) => void = () => undefined;
    let lists = 0;
    const stored: ReturnType<typeof assistant>[] = [];
    renderWith(
      service(stored, (request) => {
        if (request.method === "GET" && request.path === "/v1/assistants") {
          lists += 1;
          if (lists === 1) {
            return new Promise<Response>((resolve) => {
              first = resolve;
            });
          }
        }
        return undefined;
      }),
    );
    await openNewAssistant();
    change("Name", "Fresh");
    change("Instructions", "Answer briefly.");
    save("Create Assistant");
    const list = screen.getByRole("list", { name: "Assistants" });
    expect(await within(list).findByText("Fresh")).toBeTruthy();
    first(json(200, { assistants: [] }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(within(list).getByText("Fresh")).toBeTruthy();
  });

  it("locks the form and the list while a save is in flight", async () => {
    let answer: (response: Response) => void = () => undefined;
    const stored = [
      assistant(),
      assistant({
        assistantID: "a2",
        document: { ...document, name: "Other" },
      }),
    ];
    renderWith(
      service(stored, (request) => {
        if (request.method === "PUT") {
          return new Promise<Response>((resolve) => {
            answer = resolve;
          });
        }
        return undefined;
      }),
    );
    await openListed("Support");
    change("Instructions", "Edited.");
    save();
    expect(
      (screen.getAllByLabelText("Name")[0] as HTMLInputElement).closest(
        "fieldset",
      )?.disabled,
    ).toBe(true);
    expect(
      (screen.getByText("Other").closest("button") as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: "New Assistant",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    answer(json(200, stored[0]));
    expect(await screen.findByText(/^Saved Support/)).toBeTruthy();
    expect(
      (screen.getAllByLabelText("Name")[0] as HTMLInputElement).closest(
        "fieldset",
      )?.disabled,
    ).toBe(false);
  });

  it("keeps the list locked until an uncertain save is reconciled", async () => {
    let reread: (response: Response) => void = () => undefined;
    const stored = [
      assistant(),
      assistant({
        assistantID: "a2",
        document: { ...document, name: "Other" },
      }),
    ];
    renderWith(
      service(stored, (request) => {
        if (request.method === "PUT") {
          return { failure: "responseLost" };
        }
        if (request.method === "GET" && request.path === "/v1/assistants/a1") {
          return new Promise<Response>((resolve) => {
            reread = resolve;
          });
        }
        return undefined;
      }),
    );
    await openListed("Support");
    change("Instructions", "Edited.");
    save();
    await waitFor(() =>
      expect(
        (screen.getAllByLabelText("Name")[0] as HTMLInputElement).closest(
          "fieldset",
        )?.disabled,
      ).toBe(true),
    );
    expect(
      (screen.getByText("Other").closest("button") as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    reread(json(200, stored[0]));
    expect(await screen.findByText(uncertainSave)).toBeTruthy();
    await waitFor(() =>
      expect(
        (screen.getByText("Other").closest("button") as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
  });

  it("says the list could not be loaded instead of showing it empty", async () => {
    renderWith(
      service(
        [],
        (request) =>
          (request.path === "/v1/assistants" &&
            ({ failure: "channelFailed" } as const)) ||
          undefined,
      ),
    );
    expect(
      await screen.findByText("The Assistants could not be loaded."),
    ).toBeTruthy();
    expect(screen.queryByText("No Assistants yet.")).toBeNull();
  });

  it("shows the list loading, and loads it again from Retry after a failure", async () => {
    let lists = 0;
    renderWith(
      service([assistant()], (request) => {
        if (request.method === "GET" && request.path === "/v1/assistants") {
          lists += 1;
          if (lists === 1) {
            return { failure: "channelFailed" } as const;
          }
        }
        return undefined;
      }),
    );
    expect(screen.getByText("Loading…")).toBeTruthy();
    await screen.findByText("The Assistants could not be loaded.");
    expect(screen.queryByText("Loading…")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Support")).toBeTruthy();
    expect(lists).toBe(2);
  });

  it("keeps the Saved notice when the list refresh after a save fails", async () => {
    let saved = false;
    renderWith(
      service([assistant()], (request) => {
        if (request.method === "PUT") {
          saved = true;
          return json(200, assistant());
        }
        if (saved && request.path === "/v1/assistants") {
          return { failure: "channelFailed" };
        }
        return undefined;
      }),
    );
    await openListed("Support");
    change("Instructions", "Edited.");
    save();
    expect(await screen.findByText(/^Saved Support/)).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.getByText(/^Saved Support/)).toBeTruthy();
  });
});
