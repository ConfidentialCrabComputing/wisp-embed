import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Assistant, Model } from "../src/assistantForm.js";
import { OrganizationConsole } from "../src/organizationConsole.js";
import { RefreshProvider } from "../src/refresh.js";
import { assistant, document, fakeClient, json, models } from "./fixtures.js";

afterEach(() => {
  cleanup();
});

function changingService(listed: { assistants: Assistant[]; models?: Model[] }) {
  return fakeClient((request) => {
    if (request.path === "/v1/models") {
      return json(200, { models: listed.models ?? models });
    }
    if (request.path === "/v1/assistants") {
      return json(200, { assistants: listed.assistants });
    }
    return json(200, { revision: 1, files: [] });
  });
}

function renderConsole(listed: { assistants: Assistant[]; models?: Model[] }) {
  const client = changingService(listed);
  render(
    <RefreshProvider>
      <OrganizationConsole
        serviceURL="https://embed.example.com"
        createClient={() => client}
        route={{ view: "assistants" }}
        navigate={() => undefined}
      />
    </RefreshProvider>,
  );
  return client;
}

describe("reading the screens again", () => {
  it("lists an Assistant created elsewhere when the person comes back to the page", async () => {
    const listed = { assistants: [assistant()] };
    renderConsole(listed);
    const list = await screen.findByRole("list", { name: "Assistants" });
    expect(await within(list).findByText("Support")).toBeTruthy();
    listed.assistants = [
      assistant(),
      assistant({
        assistantID: "a2",
        document: { ...document, name: "Sales" },
      }),
    ];
    fireEvent.focus(window);
    expect(await within(list).findByText("Sales")).toBeTruthy();
  });

  it("reads the list again on Refresh, and shows a change made elsewhere to the open Assistant", async () => {
    const listed = { assistants: [assistant()] };
    renderConsole(listed);
    expect(await screen.findByDisplayValue("Support")).toBeTruthy();
    listed.assistants = [
      assistant({
        updatedAt: "2026-12-07T10:00:00.000Z",
        document: { ...document, name: "Support desk" },
      }),
    ];
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByDisplayValue("Support desk")).toBeTruthy();
  });

  it("reads the models again on Refresh, so a cap warning shows once the catalogue is back", async () => {
    const warning = "Each Turn of this model holds more than its 4,096 output tokens. With this cap, the Assistant refuses every Turn.";
    const capped = assistant({ document: { ...document, limits: { ...document.limits, tokensPerDay: 1000 } } });
    const listed: { assistants: Assistant[]; models: Model[] } = { assistants: [capped], models: [] };
    renderConsole(listed);
    expect(await screen.findByDisplayValue("Support")).toBeTruthy();
    expect(screen.queryByText(warning)).toBeNull();
    listed.models = models;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText(warning)).toBeTruthy();
  });

  it("keeps the models of Refresh when the first read of the models answers after it", async () => {
    const warning = "Each Turn of this model holds more than its 4,096 output tokens. With this cap, the Assistant refuses every Turn.";
    const capped = assistant({ document: { ...document, limits: { ...document.limits, tokensPerDay: 1000 } } });
    let answerFirst: (response: Response) => void = () => undefined;
    let modelReads = 0;
    const client = fakeClient((request) => {
      if (request.path === "/v1/models") {
        modelReads += 1;
        if (modelReads === 1) {
          return new Promise<Response>((resolve) => {
            answerFirst = resolve;
          });
        }
        return json(200, { models });
      }
      if (request.path === "/v1/assistants") {
        return json(200, { assistants: [capped] });
      }
      return json(200, { revision: 1, files: [] });
    });
    render(
      <RefreshProvider>
        <OrganizationConsole serviceURL="https://embed.example.com" createClient={() => client} route={{ view: "assistants" }} navigate={() => undefined} />
      </RefreshProvider>,
    );
    expect(await screen.findByDisplayValue("Support")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText(warning)).toBeTruthy();
    answerFirst(json(200, { models: [] }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText(warning)).toBeTruthy();
  });

  it("still opens New Assistant when a refresh reads the models while New Assistant waits for them", async () => {
    const answers: ((response: Response) => void)[] = [];
    let modelReads = 0;
    const client = fakeClient((request) => {
      if (request.path === "/v1/models") {
        modelReads += 1;
        if (modelReads === 1) {
          return json(503, { error: "memberAuthUnavailable" });
        }
        return new Promise<Response>((resolve) => {
          answers.push(resolve);
        });
      }
      if (request.path === "/v1/assistants") {
        return json(200, { assistants: [] });
      }
      return json(200, { revision: 1, files: [] });
    });
    render(
      <RefreshProvider>
        <OrganizationConsole serviceURL="https://embed.example.com" createClient={() => client} route={{ view: "assistants" }} navigate={() => undefined} />
      </RefreshProvider>,
    );
    await screen.findByText("No Assistants yet.");
    fireEvent.click(screen.getByRole("button", { name: "New Assistant" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    fireEvent.focus(window);
    await waitFor(() => expect(answers).toHaveLength(2));
    answers[1]?.(json(200, { models }));
    answers[0]?.(json(200, { models }));
    expect(await screen.findByRole("heading", { name: "New Assistant" })).toBeTruthy();
    expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe("fake-model");
  });

  it("keeps an unsaved edit when the open Assistant changed elsewhere", async () => {
    const listed = { assistants: [assistant()] };
    renderConsole(listed);
    fireEvent.change(await screen.findByDisplayValue("Support"), {
      target: { value: "Support (draft)" },
    });
    listed.assistants = [
      assistant({
        updatedAt: "2026-12-07T10:00:00.000Z",
        document: { ...document, name: "Support desk" },
      }),
    ];
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    const list = screen.getByRole("list", { name: "Assistants" });
    expect(await within(list).findByText("Support desk")).toBeTruthy();
    expect(screen.getByDisplayValue("Support (draft)")).toBeTruthy();
  });
});
