import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { APIKey, ManagementAPI } from "../src/managementAPI.js";
import { assistant } from "./fixtures.js";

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

function renderHandlers(api: Partial<ManagementAPI>) {
  const navigate = vi.fn();
  render(
    <CopilotHandlers api={() => api as ManagementAPI} navigate={navigate} />,
  );
  return {
    navigate,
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
    expect(await tool("openAssistant")({ assistantID: "a1" })).toEqual({
      opened: support.document.name,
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
