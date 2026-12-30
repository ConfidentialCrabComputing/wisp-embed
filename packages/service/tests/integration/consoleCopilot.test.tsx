import { act, cleanup, fireEvent, render, screen, waitFor as settled, within } from "@testing-library/react";
import { copilotDocument, copilotMarker } from "@wisp-embed/console/copilotAssistant";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { call, createTestAssistant, createTestOrganization } from "../helpers/api.js";
import { startConsoleService } from "../helpers/consoleService.js";
import type { ConsoleService } from "../helpers/consoleService.js";
import { consoleOrigin, memberAuthConfig } from "../helpers/memberTokens.js";
import { linkClerkOrganization, serviceConfig, startTestService, waitFor } from "../helpers/stack.js";
import { textReply, toolCallReply } from "../helpers/tools.js";
import type { ChatRequest } from "../helpers/tools.js";

const clerk = vi.hoisted(() => ({
  organizationID: "",
  getToken: async (_options: { template: string; organizationId?: string }): Promise<string | null> => null,
}));

vi.mock("@clerk/react", async () => (await import("../helpers/clerkMock.js")).signedInClerk(clerk));
const { Console } = await import("@wisp-embed/console/console");

Element.prototype.scrollIntoView = () => undefined;

let service: ConsoleService;
let copilotService: Awaited<ReturnType<typeof startTestService>>;
let copilotAssistantID: string;
const queuedCalls: { name: string; args: Record<string, unknown> }[] = [];
const copilotRequests: string[] = [];

function isCopilot(request: ChatRequest): boolean {
  return String(request.messages[0]?.content ?? "").includes(copilotMarker);
}

function copilotModel(request: ChatRequest) {
  copilotRequests.push(JSON.stringify(request));
  if (request.messages.at(-1)?.role === "tool") {
    return textReply("Accept or refuse it on the card.");
  }
  const next = queuedCalls.shift() ?? { name: "proposeAssistantChanges", args: { assistantID: service.stack.assistant.assistantID, name: "Unused" } };
  return toolCallReply([{ callID: `call_${copilotRequests.length}`, name: next.name, parts: [JSON.stringify(next.args)] }]);
}

beforeAll(async () => {
  service = await startConsoleService();
  clerk.organizationID = service.clerkOrganizationID;
  clerk.getToken = () => service.memberToken(clerk.organizationID);
  const wisp = await createTestOrganization(service.stack.service.url, "Wisp");
  await linkClerkOrganization(wisp.organizationID);
  copilotAssistantID = (await createTestAssistant(service.stack.service.url, wisp.apiKey.key, copilotDocument([consoleOrigin], "fake-model") as unknown as Record<string, unknown>)).assistantID;
  copilotService = await startTestService(serviceConfig(service.stack.fake, { memberAuth: memberAuthConfig(service.issuer.jwksURL), copilot: { organizationID: wisp.organizationID, assistantID: copilotAssistantID } }));
  service.stack.fake.set({
    responder: (request) => {
      if (isCopilot(request)) {
        return copilotModel(request);
      }
      return undefined;
    },
  });
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await copilotService.close();
  await service.close();
});

async function stored(): Promise<{ name: string; document: Record<string, unknown> }> {
  const read = await call<{ document: Record<string, unknown> & { name: string } }>(service.stack.service.url, "GET", `/v1/assistants/${service.stack.assistant.assistantID}`, { key: service.stack.key });
  return { name: read.body.document.name, document: read.body.document };
}

async function assistantName(): Promise<string> {
  return (await stored()).name;
}

async function saveElsewhere(name: string): Promise<void> {
  const { document } = await stored();
  const saved = await call(service.stack.service.url, "PUT", `/v1/assistants/${service.stack.assistant.assistantID}`, { key: service.stack.key, body: { ...document, name } });
  expect(saved.status).toBe(200);
}

async function ask(text: string): Promise<void> {
  const composer = (await screen.findByRole("textbox", { name: "Message to the Copilot" })) as HTMLInputElement;
  fireEvent.change(composer, { target: { value: text } });
  await settled(
    async () => {
      await act(async () => fireEvent.submit(composer.closest("form") as HTMLFormElement));
      expect(composer.value).toBe("");
    },
    { timeout: 15_000 },
  );
}

async function proposeRename(name: string): Promise<HTMLElement> {
  queuedCalls.push({ name: "proposeAssistantChanges", args: { assistantID: service.stack.assistant.assistantID, name } });
  const shown = screen.queryAllByRole("region", { name: /^Change the Assistant/ }).length;
  await ask(`Rename it to ${name}`);
  await waitFor(() => screen.queryAllByRole("region", { name: /^Change the Assistant/ }).length > shown, 750);
  return screen.getAllByRole("region", { name: /^Change the Assistant/ }).at(-1) as HTMLElement;
}

async function readItFirst(): Promise<void> {
  const before = copilotRequests.length;
  const replies = screen.queryAllByText("Accept or refuse it on the card.").length;
  queuedCalls.push({ name: "openAssistant", args: { assistantID: service.stack.assistant.assistantID } });
  await ask("Open it");
  await settled(() => expect(copilotRequests.slice(before).some((request) => request.includes("promptTemplate"))).toBe(true), { timeout: 15_000 });
  await settled(() => expect(screen.queryAllByText("Accept or refuse it on the card.")).toHaveLength(replies + 1), { timeout: 15_000 });
}

async function openConsole(): Promise<void> {
  window.history.replaceState(null, "", "/assistants");
  render(<Console serviceURL={copilotService.url} fetch={service.browserFetch} copilot={{ assistantID: copilotAssistantID }} />);
  fireEvent.click(await screen.findByRole("button", { name: "Ask the Copilot" }, { timeout: 10_000 }));
}

async function openInEditor(): Promise<void> {
  const name = await assistantName();
  const list = await screen.findByRole("list", { name: "Assistants" }, { timeout: 10_000 });
  fireEvent.click(await within(list).findByRole("button", { name: new RegExp(name) }, { timeout: 10_000 }));
  await waitFor(() => (screen.queryAllByLabelText("Name")[0] as HTMLInputElement | undefined)?.value === name, 750);
}

function editName(value: string): void {
  fireEvent.change(screen.getAllByLabelText("Name")[0] as HTMLElement, { target: { value } });
}

describe("the Console Copilot against the service", () => {
  it("saves a proposed change only after the Member accepts it, and nothing after a refusal", async () => {
    await openConsole();
    await readItFirst();
    const accepted = await proposeRename("Renamed by the Copilot");
    expect(within(accepted).getByRole("button", { name: "Accept" })).toBeTruthy();
    await screen.findByText("Accept or refuse it on the card.", undefined, { timeout: 10_000 });
    expect(await assistantName()).toBe("dashboard-staging");
    await act(async () => fireEvent.click(within(accepted).getByRole("button", { name: "Accept" })));
    await within(accepted).findByText(/^Saved\./, undefined, { timeout: 10_000 });
    expect(await assistantName()).toBe("Renamed by the Copilot");

    const refused = await proposeRename("Never saved");
    expect(copilotRequests.at(-1)).toMatch(/Proposal [0-9a-f-]{36} result: applied\. The Member accepted it\. The Assistant with assistantID [0-9a-f-]{36} is saved\./);
    await act(async () => fireEvent.click(within(refused).getByRole("button", { name: "Refuse" })));
    await within(refused).findByText(/^Refused\. Nothing changed\./, undefined, { timeout: 10_000 });
    expect(await assistantName()).toBe("Renamed by the Copilot");
  });

  it("keeps the Conversation and a waiting card when the Member closes the Copilot and opens it again", async () => {
    await openConsole();
    await readItFirst();
    const replies = screen.queryAllByText("Accept or refuse it on the card.").length;
    const card = await proposeRename("Kept across a close");
    await settled(() => expect(screen.queryAllByText("Accept or refuse it on the card.")).toHaveLength(replies + 1), { timeout: 10_000 });
    fireEvent.keyDown(window, { key: "j", code: "KeyJ", metaKey: true });
    await settled(() => expect(document.querySelector<HTMLElement>(".copilot-panel")?.hidden).toBe(true));
    expect(screen.queryByRole("complementary", { name: "Console Copilot" })).toBeNull();
    fireEvent.keyDown(window, { key: "j", code: "KeyJ", metaKey: true });
    const panel = await screen.findByRole("complementary", { name: "Console Copilot" });
    expect(within(panel).getByText("Rename it to Kept across a close")).toBeTruthy();
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Accept" })));
    await within(card).findByText(/^Saved\./, undefined, { timeout: 10_000 });
    expect(await assistantName()).toBe("Kept across a close");
  });

  it("saves nothing from a card when someone saved the Assistant after the proposal, and tells the Copilot", async () => {
    await openConsole();
    await readItFirst();
    const card = await proposeRename("Stale proposal");
    await saveElsewhere("Saved elsewhere");
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Accept" })));
    await within(card).findByText(/^Not saved: the Assistant changed after this proposal\./, undefined, { timeout: 10_000 });
    expect(await assistantName()).toBe("Saved elsewhere");
    queuedCalls.push({ name: "listAssistants", args: {} });
    await ask("And now?");
    await settled(() => expect(copilotRequests.some((request) => /result: stale\./.test(request))).toBe(true), { timeout: 15_000 });
  });

  it("keeps the editor's draft over a newer version and replaces it only on a second Save", async () => {
    await openConsole();
    await openInEditor();
    editName("Draft of the Member");
    await saveElsewhere("Saved while editing");
    fireEvent.click(screen.getByRole("button", { name: "Save Assistant" }));
    await screen.findByText(/^Not saved: .* changed after you opened it\. Your changes are still in the editor\./, undefined, { timeout: 10_000 });
    expect(await assistantName()).toBe("Saved while editing");
    expect((screen.getAllByLabelText("Name")[0] as HTMLInputElement).value).toBe("Draft of the Member");
    fireEvent.click(await screen.findByRole("button", { name: "Save Assistant" }, { timeout: 10_000 }));
    await screen.findByText("Saved Draft of the Member. The next Turn uses this configuration.", undefined, { timeout: 10_000 });
    expect(await assistantName()).toBe("Draft of the Member");
  });

  it("saves nothing from a card while the editor has unsaved changes, then saves once they are saved", async () => {
    await openConsole();
    await readItFirst();
    await openInEditor();
    editName("Unsaved edit");
    const card = await proposeRename("Accepted after the edit");
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Accept" })));
    await within(card).findByText(/^Nothing saved: the editor has unsaved changes\./, undefined, { timeout: 10_000 });
    expect(await assistantName()).not.toBe("Accepted after the edit");
    fireEvent.click(screen.getByRole("button", { name: "Save Assistant" }));
    await screen.findByText("Saved Unsaved edit. The next Turn uses this configuration.", undefined, { timeout: 10_000 });
    await screen.findByRole("button", { name: "Save Assistant" }, { timeout: 10_000 });
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Accept" })));
    await within(card).findByText(/^Not saved: the Assistant changed after this proposal\./, undefined, { timeout: 10_000 });
    expect(await assistantName()).toBe("Unsaved edit");
  });

  it("gives the Copilot every field of an Assistant, and shows no card for a proposal the service refuses", async () => {
    await openConsole();
    const { document } = await stored();
    queuedCalls.push({ name: "openAssistant", args: { assistantID: service.stack.assistant.assistantID } });
    await ask("Open it");
    await settled(() => expect(copilotRequests.some((request) => request.includes('\\"promptTemplate\\"'))).toBe(true), { timeout: 15_000 });
    const opened = copilotRequests.find((request) => request.includes('\\"promptTemplate\\"')) ?? "";
    expect(opened).toContain(JSON.stringify(JSON.stringify((document.prompt as { template: string }).template)).slice(1, -1));
    const cards = screen.queryAllByRole("region", { name: /^Change the Assistant/ }).length;
    queuedCalls.push({
      name: "proposeAssistantChanges",
      args: { assistantID: service.stack.assistant.assistantID, clientTools: [{ name: "findOrder", description: "Finds an order", parameters: { type: "object", properties: { code: { type: "string", pattern: "^(?!test).*$" } } } }] },
    });
    await ask("Add a findOrder tool");
    await settled(() => expect(copilotRequests.some((request) => request.includes("invalid") && request.includes("clientTools.0.parameters"))).toBe(true), { timeout: 15_000 });
    expect(screen.queryAllByRole("region", { name: /^Change the Assistant/ }).length).toBe(cards);
  });

  it("lets the Copilot propose again on an Assistant it read, after the Member accepted its first change", async () => {
    await openConsole();
    queuedCalls.push({ name: "openAssistant", args: { assistantID: service.stack.assistant.assistantID } });
    await ask("Open it");
    await settled(() => expect(copilotRequests.at(-1)).toContain("promptTemplate"), { timeout: 15_000 });
    const first = await proposeRename("Accepted first");
    await act(async () => fireEvent.click(within(first).getByRole("button", { name: "Accept" })));
    await within(first).findByText(/^Saved\./, undefined, { timeout: 10_000 });
    const second = await proposeRename("Proposed after");
    expect(within(second).getByRole("button", { name: "Accept" })).toBeTruthy();
    expect(copilotRequests.some((request) => request.includes("changed after you read it"))).toBe(false);
  });

  it("offers the model's follow-up questions after its answer, and the page's questions when the service refuses them", async () => {
    await openConsole();
    const offered = async (expected: string[]) => {
      await settled(
        () => {
          const list = screen.getByRole("list", { name: "Suggestions" });
          expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual(expected);
        },
        { timeout: 15_000 },
      );
    };
    queuedCalls.push({ name: "suggestFollowUps", args: { suggestions: ["List my API keys", "Summarize dashboard-staging"] } });
    await ask("What can I ask?");
    await offered(["List my API keys", "Summarize dashboard-staging"]);
    expect(screen.queryByText(/suggestFollowUps/)).toBeNull();
    queuedCalls.push({ name: "suggestFollowUps", args: { suggestions: ["One", "Two", "Three", "Four"] } });
    await ask("And now?");
    await offered(["List my Assistants", "Create an Assistant that answers questions about orders"]);
    expect(copilotRequests.at(-1)).toContain("must NOT have more than 3 items");
  });

  it("docks the Copilot next to the page, narrows the menu while it is open, lets the Member widen it, and gives the menu back as the Member left it", async () => {
    await openConsole();
    const layout = document.querySelector(".console") as HTMLElement;
    const menu = document.querySelector(".console-sidebar") as HTMLElement;
    expect(await screen.findByRole("complementary", { name: "Console Copilot" })).toBeTruthy();
    expect(layout.dataset.copilot).toBe("true");
    expect(layout.dataset.narrow).toBe("true");
    expect(menu.dataset.moving).toBe("true");
    await settled(() => expect(menu.dataset.narrow).toBe("true"));
    fireEvent.click(screen.getByRole("button", { name: "Widen the menu" }));
    expect(layout.dataset.narrow).toBeUndefined();
    expect(screen.getByRole("complementary", { name: "Console Copilot" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close the Copilot" }));
    expect(document.querySelector(".copilot-panel")?.hasAttribute("inert")).toBe(true);
    await settled(() => expect(document.querySelector<HTMLElement>(".copilot-panel")?.hidden).toBe(true));
    expect(layout.dataset.copilot).toBeUndefined();
    expect(layout.dataset.narrow).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Narrow the menu" }));
    expect(layout.dataset.narrow).toBe("true");
    fireEvent.keyDown(window, { key: "j", code: "KeyJ", metaKey: true });
    expect(await screen.findByRole("complementary", { name: "Console Copilot" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "j", code: "KeyJ", metaKey: true });
    expect(layout.dataset.copilot).toBeUndefined();
    expect(layout.dataset.narrow).toBe("true");
  });
});
