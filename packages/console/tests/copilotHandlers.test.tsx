import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { APIKey, ManagementAPI } from "../src/managementAPI.js";
import { assistant, document, models } from "./fixtures.js";

const tools = vi.hoisted(
  () => new Map<string, (args: Record<string, unknown>) => unknown>(),
);

vi.mock("@usewisp/embed-react/useConversationClientTool", () => ({
  useConversationClientTool: (
    name: string,
    handler: (args: Record<string, unknown>) => unknown,
  ) => {
    tools.set(name, handler);
  },
}));

const { CopilotHandlers } = await import("../src/copilotHandlers.js");

afterEach(() => {
  cleanup();
  tools.clear();
});

function ok<T>(value: T) {
  return Promise.resolve({ kind: "ok" as const, value });
}

function renderHandlers(
  api: Partial<ManagementAPI>,
  readVersions = new Map<string, string>(),
) {
  const navigate = vi.fn();
  const propose = vi.fn();
  render(
    <CopilotHandlers
      api={() =>
        ({
          checkAssistant: () => ok(undefined),
          ...api,
        }) as ManagementAPI
      }
      navigate={navigate}
      propose={propose}
      readVersions={readVersions}
    />,
  );
  return {
    navigate,
    propose,
    tool: (name: string) => {
      const handler = tools.get(name);
      if (!handler) {
        throw new Error(`No handler for ${name}`);
      }
      return handler;
    },
  };
}

function key(keyID: string, assistantIDs: string[] | null): APIKey {
  return {
    keyID,
    name: keyID,
    assistantIDs,
    createdByMember: "user_a",
    createdAt: "2026-11-01",
    lastUsedAt: null,
    state: "active",
    pendingUntil: null,
  };
}

describe("the Copilot's Client Tools", () => {
  it("opens a known page and refuses an unknown one", () => {
    const { navigate, tool } = renderHandlers({});
    expect(tool("navigate")({ page: "usage" })).toEqual({ opened: "usage" });
    expect(navigate).toHaveBeenCalledWith({ view: "usage" });
    expect(() => tool("navigate")({ page: "billing" })).toThrow(/no page/);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("shows the follow-up questions without a call to the Console", () => {
    const { navigate, propose, tool } = renderHandlers({});
    expect(
      tool("suggestFollowUps")({ suggestions: ["List my API keys"] }),
    ).toEqual({ shown: true });
    expect(navigate).not.toHaveBeenCalled();
    expect(propose).not.toHaveBeenCalled();
  });

  it("returns Assistant names and models, and opens one by id", async () => {
    const support = assistant({ assistantID: "a1" });
    const { navigate, tool } = renderHandlers({
      listAssistants: () => ok([support]),
      readAssistant: () => ok(support),
    });
    expect(await tool("listAssistants")({})).toEqual({
      assistants: [
        {
          assistantID: "a1",
          name: support.document.name,
          model: support.document.model,
        },
      ],
    });
    const { prompt, limits, ...rest } = support.document;
    expect(await tool("openAssistant")({ assistantID: "a1" })).toEqual({
      opened: support.document.name,
      assistant: {
        assistantID: "a1",
        ...rest,
        promptTemplate: prompt.template,
        ...limits,
      },
    });
    expect(navigate).toHaveBeenCalledWith({
      view: "knowledgeBase",
      assistantID: "a1",
    });
  });

  it("does not navigate when the Assistant to open cannot be read", async () => {
    const { navigate, tool } = renderHandlers({
      readAssistant: () => Promise.resolve({ kind: "unknown" as const }),
    });
    await expect(
      Promise.resolve(tool("openAssistant")({ assistantID: "gone" })),
    ).rejects.toThrow(/could not be read/);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("returns the whole usage with Assistant names instead of ids", async () => {
    const support = assistant({ assistantID: "a1" });
    const { tool } = renderHandlers({
      listAssistants: () => ok([support]),
      readUsage: () =>
        ok({
          month: "2026-11",
          organization: {
            monthlyTokenLimit: 10,
            usedTokens: 4,
            remainingTokens: 6,
          },
          assistants: [
            {
              assistantID: "a1",
              inputTokens: 2,
              cachedInputTokens: 0,
              outputTokens: 1,
              dictatedSeconds: 0,
            },
            {
              assistantID: "gone",
              inputTokens: 3,
              cachedInputTokens: 0,
              outputTokens: 1,
              dictatedSeconds: 0,
            },
          ],
        }),
    });
    const usage = await tool("readUsage")({});
    expect(usage).toEqual({
      month: "2026-11",
      monthlyTokenLimit: 10,
      usedTokens: 4,
      remainingTokens: 6,
      assistants: [
        { name: support.document.name, inputTokens: 2, outputTokens: 1 },
        { name: "Deleted Assistant", inputTokens: 3, outputTokens: 1 },
      ],
    });
    expect(JSON.stringify(usage)).not.toMatch(/"a1"|gone/);
  });

  it("fails the usage when the Console refuses it", async () => {
    const { tool } = renderHandlers({
      readUsage: () => Promise.resolve({ kind: "unknown" as const }),
      listAssistants: () => ok([]),
    });
    await expect(Promise.resolve(tool("readUsage")({}))).rejects.toThrow(
      /usage could not be read/,
    );
  });

  it("lists API keys with their scope and state, and never their id or Assistant ids", async () => {
    const { tool } = renderHandlers({
      listAPIKeys: () =>
        ok([
          key("every", null),
          key("none", []),
          key("one", ["a1"]),
          key("many", ["a1", "a2"]),
          {
            ...key("waiting", null),
            state: "pending",
            pendingUntil: "2026-11-02T00:00:00.000Z",
          },
        ]),
    });
    const keys = await tool("listAPIKeys")({});
    expect(keys).toEqual({
      keys: [
        {
          name: "every",
          scope: "all Assistants",
          createdAt: "2026-11-01",
          lastUsedAt: null,
          state: "active",
          pendingUntil: null,
        },
        {
          name: "none",
          scope: "0 Assistants",
          createdAt: "2026-11-01",
          lastUsedAt: null,
          state: "active",
          pendingUntil: null,
        },
        {
          name: "one",
          scope: "1 Assistant",
          createdAt: "2026-11-01",
          lastUsedAt: null,
          state: "active",
          pendingUntil: null,
        },
        {
          name: "many",
          scope: "2 Assistants",
          createdAt: "2026-11-01",
          lastUsedAt: null,
          state: "active",
          pendingUntil: null,
        },
        {
          name: "waiting",
          scope: "all Assistants",
          createdAt: "2026-11-01",
          lastUsedAt: null,
          state: "pending",
          pendingUntil: "2026-11-02T00:00:00.000Z",
        },
      ],
    });
    expect(JSON.stringify(keys)).not.toMatch(/keyID|assistantIDs|a1|user_a/);
  });

  it("fails the API keys when the Console refuses them", async () => {
    const { tool } = renderHandlers({
      listAPIKeys: () => Promise.resolve({ kind: "unknown" as const }),
    });
    await expect(Promise.resolve(tool("listAPIKeys")({}))).rejects.toThrow(
      /API keys could not be read/,
    );
  });
});

describe("the Copilot's proposals", () => {
  it("shows a valid new Assistant to the Member and saves nothing", async () => {
    const createAssistant = vi.fn();
    const { tool, propose } = renderHandlers({
      listModels: () => ok(models),
      createAssistant,
    });
    const answer = await tool("proposeAssistant")({
      name: "Orders",
      promptTemplate: "You answer about orders.",
    });
    expect(answer).toEqual({
      state: "waitingForMember",
      proposalID: expect.any(String),
    });
    expect(propose).toHaveBeenCalledTimes(1);
    expect(propose.mock.calls[0]?.[0]).toMatchObject({
      proposalID: (answer as { proposalID: string }).proposalID,
      assistantID: undefined,
      state: "waiting",
      after: { name: "Orders", model: "fake-model" },
    });
    expect(createAssistant).not.toHaveBeenCalled();
  });

  it("returns the issues of an invalid proposal and shows no card", async () => {
    const { tool, propose } = renderHandlers({ listModels: () => ok(models) });
    const answer = await tool("proposeAssistant")({
      name: "Orders",
      promptTemplate: "You answer about orders.",
      model: "gone-model",
      retentionMinutes: 5,
    });
    expect(answer).toMatchObject({
      state: "invalid",
      issues: [
        { path: "retentionMinutes" },
        { path: "model", message: expect.stringContaining("fake-model") },
      ],
    });
    expect(propose).not.toHaveBeenCalled();
  });

  it("proposes changes on the Assistant as it is now", async () => {
    const replaceAssistant = vi.fn();
    const { tool, propose } = renderHandlers({
      listModels: () => ok(models),
      readAssistant: () => ok(assistant()),
      replaceAssistant,
    });
    const answer = await tool("proposeAssistantChanges")({
      assistantID: "a1",
      promptTemplate: "You help every customer.",
    });
    expect(answer).toMatchObject({ state: "waitingForMember" });
    expect(propose.mock.calls[0]?.[0]).toMatchObject({
      assistantID: "a1",
      baseUpdatedAt: "2026-01-02T00:00:00.000Z",
      before: document,
      after: {
        ...document,
        prompt: { template: "You help every customer.", variables: [] },
      },
      changes: [
        {
          label: "Prompt",
          before: "You help on the {{plan}} plan.",
          after: "You help every customer.",
        },
      ],
    });
    expect(replaceAssistant).not.toHaveBeenCalled();
  });

  it("refuses a change built on a version of the Assistant older than the saved one", async () => {
    let current = assistant();
    const { tool, propose } = renderHandlers({
      listModels: () => ok(models),
      readAssistant: () => ok(current),
    });
    await tool("openAssistant")({ assistantID: "a1" });
    current = assistant({ updatedAt: "2026-01-03T00:00:00.000Z" });
    await expect(
      Promise.resolve(
        tool("proposeAssistantChanges")({
          assistantID: "a1",
          promptTemplate: "You help every customer.",
        }),
      ),
    ).rejects.toThrow(/changed after you read it/);
    expect(propose).not.toHaveBeenCalled();
    await tool("openAssistant")({ assistantID: "a1" });
    expect(
      await tool("proposeAssistantChanges")({
        assistantID: "a1",
        promptTemplate: "You help every customer.",
      }),
    ).toMatchObject({ state: "waitingForMember" });
  });

  it("keeps a stored name the proposal does not change", async () => {
    const { tool, propose } = renderHandlers({
      listModels: () => ok(models),
      readAssistant: () =>
        ok(assistant({ document: { ...document, name: " Support " } })),
    });
    await tool("proposeAssistantChanges")({
      assistantID: "a1",
      dictation: false,
    });
    expect(propose.mock.calls[0]?.[0]).toMatchObject({
      after: { name: " Support " },
      changes: [{ label: "Dictation", before: "On", after: "Off" }],
    });
  });

  it("gives the service's issues with the tool's own field names, and shows no card", async () => {
    const checkAssistant = vi.fn(() =>
      Promise.resolve({
        kind: "invalid" as const,
        issues: [
          { path: "clientTools.0.parameters", message: "Not RE2" },
          { path: "prompt.template", message: "A slot is written {{x}}" },
          { path: "limits.imageBytes", message: "Too big" },
        ],
      }),
    );
    const { tool, propose } = renderHandlers({
      listModels: () => ok(models),
      checkAssistant,
    });
    const answer = await tool("proposeAssistant")({
      name: "Orders",
      promptTemplate: "You answer about orders.",
    });
    expect(answer).toEqual({
      state: "invalid",
      issues: [
        { path: "clientTools.0.parameters", message: "Not RE2" },
        { path: "promptTemplate", message: "A slot is written {{x}}" },
        { path: "imageBytes", message: "Too big" },
      ],
    });
    expect(checkAssistant).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Orders" }),
    );
    expect(propose).not.toHaveBeenCalled();
  });

  it("fails the call when the service cannot check the proposal", async () => {
    const { tool, propose } = renderHandlers({
      listModels: () => ok(models),
      checkAssistant: () => Promise.resolve({ kind: "unknown" as const }),
    });
    await expect(
      tool("proposeAssistant")({
        name: "Orders",
        promptTemplate: "You answer about orders.",
      }),
    ).rejects.toThrow("The service could not check the proposal.");
    expect(propose).not.toHaveBeenCalled();
  });

  it("refuses a proposal that changes nothing", async () => {
    const { tool, propose } = renderHandlers({
      listModels: () => ok(models),
      readAssistant: () => ok(assistant()),
    });
    expect(
      await tool("proposeAssistantChanges")({
        assistantID: "a1",
        name: "Support",
      }),
    ).toEqual({
      state: "invalid",
      issues: [{ path: "", message: "The proposal changes nothing." }],
    });
    expect(propose).not.toHaveBeenCalled();
  });

  it("fails the call when the Assistant cannot be read", async () => {
    const { tool } = renderHandlers({
      listModels: () => ok(models),
      readAssistant: () =>
        Promise.resolve({ kind: "refused", status: 404, error: "notFound" }),
    });
    await expect(
      tool("proposeAssistantChanges")({ assistantID: "a9", name: "X" }),
    ).rejects.toThrow();
  });
});
