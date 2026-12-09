import { copilotMarker } from "@wisp-embed/console/copilotAssistant";
import { createServerClient } from "@usewisp/embed-server/serverClient";
import type { ServerClient } from "@usewisp/embed-server/serverClient";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { provisionCopilot } from "../../scripts/copilotProvisioning.js";
import { call, createTestAssistant } from "../helpers/api.js";
import { startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const consoleOrigin = "https://console.example";
let stack: Stack;
let server: ServerClient;

beforeAll(async () => {
  stack = await startStack();
  server = createServerClient({ serviceURL: stack.service.url, apiKey: stack.key, verification: "off" });
});

afterAll(async () => {
  server.close();
  await stack.close();
});

async function templateOf(assistantID: string): Promise<{ template: string; allowedOrigins: string[]; tools: string[] }> {
  const read = await call<{ document: { prompt: { template: string }; allowedOrigins: string[]; clientTools: { name: string }[] } }>(stack.service.url, "GET", `/v1/assistants/${assistantID}`, { key: stack.key });
  return { template: read.body.document.prompt.template, allowedOrigins: read.body.document.allowedOrigins, tools: read.body.document.clientTools.map((tool) => tool.name) };
}

describe("the Console Copilot setup", () => {
  it("creates the Copilot for the Console's origin and names both IDs for the service", async () => {
    const setup = await provisionCopilot(server, { consoleOrigins: [consoleOrigin], model: "fake-model" });
    expect(setup).toEqual({ organizationID: stack.organization.organizationID, assistantID: expect.any(String), created: true });
    const stored = await templateOf(setup.assistantID);
    expect(stored.template.startsWith(copilotMarker)).toBe(true);
    expect(stored.allowedOrigins).toEqual([consoleOrigin]);
    const limits = await call<{ document: { limits: { imagesPerMessage: number; documentsPerMessage: number } } }>(stack.service.url, "GET", `/v1/assistants/${setup.assistantID}`, { key: stack.key });
    expect(limits.body.document.limits).toMatchObject({ imagesPerMessage: 0, documentsPerMessage: 0 });
    expect(stored.tools).toEqual(["navigate", "listAssistants", "openAssistant", "readUsage", "listAPIKeys", "proposeAssistant", "proposeAssistantChanges", "suggestFollowUps"]);
  });

  it("replaces the Copilot whose ID is given, for several Console origins", async () => {
    const first = await provisionCopilot(server, { consoleOrigins: [consoleOrigin], model: "fake-model" });
    const again = await provisionCopilot(server, { consoleOrigins: [consoleOrigin, "https://console.usewisp.io"], assistantID: first.assistantID, model: "fake-model" });
    expect(again).toEqual({ organizationID: stack.organization.organizationID, assistantID: first.assistantID, created: false });
    expect((await templateOf(first.assistantID)).allowedOrigins).toEqual([consoleOrigin, "https://console.usewisp.io"]);
  });

  it("keeps the Copilot's model when a replacement names none", async () => {
    const first = await provisionCopilot(server, { consoleOrigins: [consoleOrigin], model: "fake-other" });
    await provisionCopilot(server, { consoleOrigins: [consoleOrigin], assistantID: first.assistantID });
    const read = await call<{ document: { model: string } }>(stack.service.url, "GET", `/v1/assistants/${first.assistantID}`, { key: stack.key });
    expect(read.body.document.model).toBe("fake-other");
  });

  it("replaces nothing when the Copilot changes between its read and its replacement", async () => {
    const first = await provisionCopilot(server, { consoleOrigins: [consoleOrigin], model: "fake-model" });
    const hotfix = "https://hotfix.example";
    const racing: ServerClient = {
      mintSessionToken: (options) => server.mintSessionToken(options),
      get status() {
        return server.status;
      },
      close: () => undefined,
      request: async (request) => {
        if (request.method === "PUT") {
          const read = await call<{ document: Record<string, unknown> }>(stack.service.url, "GET", `/v1/assistants/${first.assistantID}`, { key: stack.key });
          await call(stack.service.url, "PUT", `/v1/assistants/${first.assistantID}`, { key: stack.key, body: { ...read.body.document, allowedOrigins: [hotfix] } });
        }
        return server.request(request);
      },
    };
    await expect(provisionCopilot(racing, { consoleOrigins: [consoleOrigin], assistantID: first.assistantID })).rejects.toThrow(`The Assistant ${first.assistantID} changed during the setup: nothing was replaced. Run the setup again.`);
    expect((await templateOf(first.assistantID)).allowedOrigins).toEqual([hotfix]);
  });

  it("refuses to replace an Assistant that is not a Copilot", async () => {
    const other = await createTestAssistant(stack.service.url, stack.key);
    await expect(provisionCopilot(server, { consoleOrigins: [consoleOrigin], assistantID: other.assistantID, model: "fake-model" })).rejects.toThrow(`The Assistant ${other.assistantID} is not a Console Copilot`);
    expect((await templateOf(other.assistantID)).template.startsWith(copilotMarker)).toBe(false);
  });
});
