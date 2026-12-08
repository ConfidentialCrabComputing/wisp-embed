import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import type { Route } from "../src/consoleRoutes.js";
import { models } from "./fixtures.js";

interface ProviderProps {
  getSessionToken: () => Promise<SessionToken>;
  assistantID: string;
  serviceURL: string;
}

const conversation = vi.hoisted(() => ({
  mounted: 0,
  provider: undefined as ProviderProps | undefined,
  conversationID: undefined as string | undefined,
  startSession: vi.fn(),
  sendContextualUpdate: vi.fn(async () => undefined),
  messages: [] as unknown[],
  tools: new Map<string, (args: Record<string, unknown>) => unknown>(),
}));

vi.mock("@usewisp/embed-react/conversationProvider", () => ({
  ConversationProvider: (props: ProviderProps & { children: ReactNode }) => {
    conversation.mounted += 1;
    conversation.provider = props;
    return props.children;
  },
}));

vi.mock("@usewisp/embed-react/useConversation", () => ({
  useConversation: () => ({
    status: "connected",
    messages: conversation.messages,
    reply: "",
    isReplying: false,
    conversationID: conversation.conversationID,
    startSession: conversation.startSession,
    sendContextualUpdate: conversation.sendContextualUpdate,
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

afterEach(() => {
  cleanup();
  conversation.mounted = 0;
  conversation.provider = undefined;
  conversation.conversationID = undefined;
  conversation.startSession.mockReset();
  conversation.sendContextualUpdate.mockClear();
  conversation.messages = [];
  conversation.tools.clear();
});

function managementClient(request = vi.fn()) {
  return { request, status: "active" as const, close: vi.fn() };
}

function renderCopilot(fetch = vi.fn(), request = vi.fn()) {
  const clients: ReturnType<typeof managementClient>[] = [];
  const copilot = (route: Route) => (
    <Copilot
      settings={{ assistantID: "copilot" }}
      serviceURL="http://127.0.0.1:8787"
      verification="off"
      fetch={fetch}
      createClient={() => {
        const client = managementClient(request);
        clients.push(client);
        return client;
      }}
      route={route}
      navigate={vi.fn()}
    />
  );
  const { rerender } = render(copilot({ view: "usage" }));
  return {
    clients,
    fetch,
    showRoute: (route: Route) => rerender(copilot(route)),
  };
}

function openCopilot(): void {
  fireEvent.click(screen.getByRole("button", { name: "Ask the Copilot" }));
}

function closeCopilot(): void {
  fireEvent.click(screen.getByRole("button", { name: "Close the Copilot" }));
}

function sessionToken(): () => Promise<SessionToken> {
  const getSessionToken = conversation.provider?.getSessionToken;
  if (!getSessionToken) {
    throw new Error("The provider is not mounted");
  }
  return getSessionToken;
}

describe("the Console Copilot", () => {
  it("starts nothing until the Member opens it, and stops it on Close", () => {
    const { clients, fetch } = renderCopilot();
    expect(conversation.mounted).toBe(0);
    expect(clients).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
    openCopilot();
    expect(
      screen.getByRole("dialog", { name: "Console Copilot" }),
    ).toBeTruthy();
    closeCopilot();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(clients[0]?.close).toHaveBeenCalled();
  });

  it("focuses the composer on open, closes on Escape and gives focus back to the launcher", () => {
    renderCopilot();
    openCopilot();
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

  it("starts a fresh Conversation with a fresh Console client each time it opens", () => {
    const { clients } = renderCopilot();
    openCopilot();
    expect(conversation.startSession).toHaveBeenCalledTimes(1);
    expect(conversation.provider?.assistantID).toBe("copilot");
    closeCopilot();
    openCopilot();
    expect(conversation.startSession).toHaveBeenCalledTimes(2);
    expect(clients).toHaveLength(2);
    expect(clients[0]?.close).toHaveBeenCalled();
    expect(clients[1]?.close).not.toHaveBeenCalled();
  });

  it("does not start a second Conversation when one is open", () => {
    conversation.conversationID = "c1";
    renderCopilot();
    openCopilot();
    expect(conversation.startSession).not.toHaveBeenCalled();
  });

  it("asks the service for a Copilot Session Token through the Console's channel", async () => {
    const token = { token: "wst_abc", expiresIn: 600 };
    const request = vi.fn(async () => Response.json(token, { status: 201 }));
    const { fetch } = renderCopilot(vi.fn(), request);
    openCopilot();
    await expect(sessionToken()()).resolves.toEqual(token);
    expect(request).toHaveBeenCalledWith({
      method: "POST",
      path: "/v1/copilot/session-tokens",
      body: {},
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a refused or malformed Session Token answer", async () => {
    const answers = [
      Response.json({ error: "copilotUnavailable" }, { status: 404 }),
      Response.json({ token: "not-a-session-token", expiresIn: 600 }),
    ];
    renderCopilot(
      vi.fn(),
      vi.fn(async () => answers.shift() as Response),
    );
    openCopilot();
    await expect(sessionToken()()).rejects.toThrow(
      "The service gave no Copilot Session Token (copilotUnavailable)",
    );
    await expect(sessionToken()()).rejects.toThrow();
  });

  it("tells the Copilot which page the Member has open, and each new one", () => {
    conversation.conversationID = "c1";
    const { showRoute } = renderCopilot();
    expect(conversation.sendContextualUpdate).not.toHaveBeenCalled();
    openCopilot();
    expect(conversation.sendContextualUpdate).toHaveBeenLastCalledWith(
      "The Member has the Usage page open.",
    );
    showRoute({ view: "knowledgeBase", assistantID: "a1" });
    expect(conversation.sendContextualUpdate).toHaveBeenLastCalledWith(
      'The Member has the editor of the Assistant with assistantID "a1" open.',
    );
    expect(conversation.sendContextualUpdate).toHaveBeenCalledTimes(2);
  });

  it("waits for a Conversation before it shares the page", () => {
    renderCopilot();
    openCopilot();
    expect(conversation.sendContextualUpdate).not.toHaveBeenCalled();
  });

  it("keeps each proposal of the Copilot's tools and shows the Member's decision on its card", async () => {
    const request = vi.fn(async ({ path }: { path: string }) => {
      if (path === "/v1/assistants/check") {
        return new Response(null, { status: 204 });
      }
      return Response.json({ models });
    });
    const { showRoute } = renderCopilot(vi.fn(), request);
    openCopilot();
    const propose = conversation.tools.get("proposeAssistant");
    if (!propose) {
      throw new Error("proposeAssistant is not registered");
    }
    const answer = (await act(async () =>
      propose({ name: "Orders", promptTemplate: "You answer about orders." }),
    )) as { proposalID: string };
    conversation.messages = [
      {
        key: "t1",
        role: "tools",
        text: "",
        outstanding: false,
        calls: [
          {
            callID: "c1",
            name: "proposeAssistant",
            arguments: {},
            outcome: { status: "ok", result: answer },
          },
        ],
      },
    ];
    showRoute({ view: "assistants" });
    const card = screen.getByRole("region", {
      name: 'Create the Assistant "Orders"?',
    });
    await act(async () =>
      fireEvent.click(within(card).getByRole("button", { name: "Refuse" })),
    );
    expect(within(card).getByRole("status").textContent).toBe(
      "Refused. Nothing changed. ",
    );
    expect(within(card).queryByRole("button")).toBeNull();
    expect(request.mock.calls.map(([sent]) => sent.path)).toEqual([
      "/v1/models",
      "/v1/assistants/check",
    ]);
  });
});

describe("the Copilot settings", () => {
  it("turn the Copilot on only with an Assistant ID", async () => {
    const { copilotSettings } = await import("../src/copilot.js");
    expect(copilotSettings(undefined)).toBeUndefined();
    expect(copilotSettings("")).toBeUndefined();
    expect(copilotSettings("a1")).toEqual({ assistantID: "a1" });
  });
});
