import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ManagementAPI } from "../src/managementAPI.js";
import { assistant } from "./fixtures.js";

const conversation = vi.hoisted(() => ({
  mounted: 0,
  tools: new Map<string, (args: Record<string, unknown>) => unknown>(),
}));

vi.mock("@usewisp/embed-react/conversationProvider", () => ({
  ConversationProvider: ({ children }: { children: ReactNode }) => {
    conversation.mounted += 1;
    return children;
  },
}));

vi.mock("@usewisp/embed-react/useConversation", () => ({
  useConversation: () => ({
    status: "connected",
    messages: [],
    reply: "",
    isReplying: false,
    conversationID: "c1",
    startSession: () => undefined,
    sendUserMessage: async () => undefined,
  }),
}));

vi.mock("@usewisp/embed-react/useConversationClientTool", () => ({
  useConversationClientTool: (
    name: string,
    handler: (args: Record<string, unknown>) => unknown,
  ) => {
    conversation.tools.set(name, handler);
  },
}));

Element.prototype.scrollIntoView = () => undefined;

const { Copilot } = await import("../src/copilot.js");
const { CopilotHandlers } = await import("../src/copilotHandlers.js");

afterEach(() => {
  cleanup();
  conversation.mounted = 0;
  conversation.tools.clear();
});

function renderCopilot(fetch = vi.fn()) {
  const client = { request: vi.fn(), status: "active" as const, close: vi.fn() };
  render(
    <Copilot
      settings={{ assistantID: "copilot", tokenURL: "http://backend/token" }}
      serviceURL="http://127.0.0.1:8787"
      verification="off"
      fetch={fetch}
      getCredential={async () => "member-token"}
      createClient={() => client}
      navigate={vi.fn()}
    />,
  );
  return { client, fetch };
}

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
      const handler = conversation.tools.get(name);
      if (!handler) {
        throw new Error(`No handler for ${name}`);
      }
      return handler;
    },
  };
}

describe("the Console Copilot", () => {
  it("starts nothing until the Member opens it, and stops it on Close", () => {
    const { client, fetch } = renderCopilot();
    expect(conversation.mounted).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Ask the Copilot" }));
    expect(
      screen.getByRole("dialog", { name: "Console Copilot" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close the Copilot" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(client.close).toHaveBeenCalled();
  });

  it("focuses the composer on open, closes on Escape and gives focus back to the launcher", () => {
    renderCopilot();
    fireEvent.click(screen.getByRole("button", { name: "Ask the Copilot" }));
    const composer = screen.getByRole("textbox", {
      name: "Message to the Copilot",
    });
    expect(document.activeElement).toBe(composer);
    fireEvent.keyDown(composer, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Ask the Copilot" }),
    );
  });
});

describe("the Copilot's Client Tools", () => {
  it("opens a known page and refuses an unknown one", () => {
    const { navigate, tool } = renderHandlers({});
    expect(tool("navigate")({ page: "usage" })).toEqual({ opened: "usage" });
    expect(navigate).toHaveBeenCalledWith({ view: "usage" });
    expect(() => tool("navigate")({ page: "billing" })).toThrow(/no page/);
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

  it("names a deleted Assistant in the usage without its id", async () => {
    const { tool } = renderHandlers({
      listAssistants: () => ok([]),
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
    expect(JSON.stringify(usage)).not.toContain("gone");
    expect(usage).toMatchObject({
      usedTokens: 4,
      assistants: [{ name: "Deleted Assistant" }],
    });
  });

  it("lists API keys without their id, and fails when the Console refuses", async () => {
    const { tool } = renderHandlers({
      listAPIKeys: () =>
        ok([
          {
            keyID: "k1",
            name: "backend",
            assistantIDs: ["a1"],
            createdAt: "2026-11-01",
            lastUsedAt: null,
          },
        ]),
      readUsage: () => Promise.resolve({ kind: "unknown" as const }),
      listAssistants: () => ok([]),
    });
    const keys = await tool("listAPIKeys")({});
    expect(keys).toEqual({
      keys: [
        {
          name: "backend",
          scope: "1 Assistant",
          createdAt: "2026-11-01",
          lastUsedAt: null,
        },
      ],
    });
    await expect(Promise.resolve(tool("readUsage")({}))).rejects.toThrow(
      /could not be read/,
    );
  });
});
