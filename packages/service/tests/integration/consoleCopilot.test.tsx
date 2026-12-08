import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { copilotDocument, copilotMarker } from "@wisp-embed/console/copilotAssistant";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { call, createTestAssistant, createTestOrganization } from "../helpers/api.js";
import { startConsoleService } from "../helpers/consoleService.js";
import type { ConsoleService } from "../helpers/consoleService.js";
import { consoleOrigin, memberAuthConfig } from "../helpers/memberTokens.js";
import { serviceConfig, startTestService, waitFor } from "../helpers/stack.js";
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
const proposedNames: string[] = [];
const copilotRequests: string[] = [];

function isCopilot(request: ChatRequest): boolean {
  return String(request.messages[0]?.content ?? "").includes(copilotMarker);
}

function copilotModel(request: ChatRequest) {
  copilotRequests.push(JSON.stringify(request));
  if (request.messages.at(-1)?.role === "tool") {
    return textReply("Accept or refuse it on the card.");
  }
  const name = proposedNames.shift() ?? "Unused";
  return toolCallReply([{ callID: `call_${name.replaceAll(" ", "")}`, name: "proposeAssistantChanges", parts: [JSON.stringify({ assistantID: service.stack.assistant.assistantID, name })] }]);
}

beforeAll(async () => {
  service = await startConsoleService();
  clerk.organizationID = service.clerkOrganizationID;
  clerk.getToken = () => service.memberToken(clerk.organizationID);
  const wisp = await createTestOrganization(service.stack.service.url, "Wisp");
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

async function assistantName(): Promise<string> {
  const read = await call<{ document: { name: string } }>(service.stack.service.url, "GET", `/v1/assistants/${service.stack.assistant.assistantID}`, { key: service.stack.key });
  return read.body.document.name;
}

async function proposeRename(name: string): Promise<HTMLElement> {
  proposedNames.push(name);
  const shown = screen.queryAllByRole("region", { name: /^Change the Assistant/ }).length;
  const composer = await screen.findByRole("textbox", { name: "Message to the Copilot" });
  fireEvent.change(composer, { target: { value: `Rename it to ${name}` } });
  await act(async () => fireEvent.submit(composer.closest("form") as HTMLFormElement));
  await waitFor(() => screen.queryAllByRole("region", { name: /^Change the Assistant/ }).length > shown, 750);
  return screen.getAllByRole("region", { name: /^Change the Assistant/ }).at(-1) as HTMLElement;
}

describe("the Console Copilot against the service", () => {
  it("saves a proposed change only after the Member accepts it, and nothing after a refusal", async () => {
    window.history.replaceState(null, "", "/assistants");
    render(<Console serviceURL={copilotService.url} fetch={service.browserFetch} copilot={{ assistantID: copilotAssistantID }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Ask the Copilot" }, { timeout: 10_000 }));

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
});
