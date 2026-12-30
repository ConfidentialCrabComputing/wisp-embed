import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@usewisp/embed-react/conversationStore";
import type { ManagementAPI } from "../src/managementAPI.js";
import { changedFields } from "../src/copilotProposals.js";
import type { Proposal } from "../src/copilotProposals.js";
import {
  UnsavedEditsProvider,
  useHasUnsavedEdits,
  useReportUnsavedEdits,
} from "../src/unsavedEdits.js";
import { RefreshProvider, useRefreshEpoch } from "../src/refresh.js";
import { assistant, document, models } from "./fixtures.js";

function document_() {
  return globalThis.document;
}

const conversation = vi.hoisted(() => ({
  messages: [] as unknown[],
  reply: "",
  isReplying: false,
  capabilities: undefined as { dictation: boolean } | undefined,
  sendUserMessage: vi.fn(),
  sendContextualUpdate: vi.fn(),
  endSession: vi.fn(),
}));

vi.mock("@usewisp/embed-react/useConversation", () => ({
  useConversation: () => ({
    status: "connected",
    messages: conversation.messages,
    reply: conversation.reply,
    isReplying: conversation.isReplying,
    conversationID: "c1",
    capabilities: conversation.capabilities,
    startSession: () => undefined,
    endSession: conversation.endSession,
    sendUserMessage: conversation.sendUserMessage,
    sendContextualUpdate: conversation.sendContextualUpdate,
  }),
}));

const dictation = vi.hoisted(() => ({
  status: "idle",
  partialText: undefined as string | undefined,
  result: undefined as unknown,
  start: vi.fn(),
  stop: vi.fn(),
}));

vi.mock("@usewisp/embed-react/useDictation", () => ({
  useDictation: () => ({
    status: dictation.status,
    partialText: dictation.partialText,
    result: dictation.result,
    start: dictation.start,
    stop: dictation.stop,
  }),
}));

Element.prototype.scrollIntoView = () => undefined;

const { CopilotPanel } = await import("../src/copilotPanel.js");

function panelProps() {
  return {
    onClose: vi.fn(),
    proposals: [],
    api: () => ({}) as ManagementAPI,
    navigate: vi.fn(),
    update: vi.fn(),
    remember: vi.fn(),
  };
}

afterEach(() => {
  cleanup();
  conversation.messages = [];
  conversation.reply = "";
  conversation.isReplying = false;
  conversation.capabilities = undefined;
  dictation.status = "idle";
  dictation.partialText = undefined;
  dictation.result = undefined;
  dictation.start.mockReset();
  dictation.stop.mockReset();
  conversation.sendUserMessage.mockReset();
  conversation.sendContextualUpdate.mockReset();
  conversation.endSession.mockReset();
});

function composer(): HTMLTextAreaElement {
  return screen.getByRole("textbox", { name: "Message to the Copilot" });
}

function send(text: string): void {
  fireEvent.change(composer(), { target: { value: text } });
  fireEvent.submit(composer().closest("form") as HTMLFormElement);
}

function tools(key: string, names: string[], outstanding: boolean): Message {
  return {
    key,
    source: "currentClient",
    role: "tools",
    text: "",
    outstanding,
    calls: names.map((name) => ({ callID: name, name, arguments: {} })),
  };
}

describe("the Copilot panel's composer", () => {
  it("sends the trimmed message once and ignores a blank one", () => {
    conversation.sendUserMessage.mockResolvedValue(undefined);
    render(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    send("   ");
    expect(conversation.sendUserMessage).not.toHaveBeenCalled();
    send("  Show me the usage  ");
    expect(conversation.sendUserMessage).toHaveBeenCalledTimes(1);
    expect(conversation.sendUserMessage).toHaveBeenCalledWith(
      "Show me the usage",
    );
    expect(composer().value).toBe("");
  });

  it("sends on Enter and keeps a new line on Shift+Enter", () => {
    conversation.sendUserMessage.mockResolvedValue(undefined);
    render(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    fireEvent.change(composer(), { target: { value: "First line" } });
    fireEvent.keyDown(composer(), { key: "Enter", shiftKey: true });
    fireEvent.keyDown(composer(), { key: "Enter", isComposing: true });
    expect(conversation.sendUserMessage).not.toHaveBeenCalled();
    fireEvent.keyDown(composer(), { key: "Enter" });
    expect(conversation.sendUserMessage).toHaveBeenCalledWith("First line");
  });

  it("puts the caret back in the composer when it opens again before it has left", () => {
    const view = render(
      <CopilotPanel
        route={{ view: "usage" }}
        {...panelProps()}
        leaving="wide"
      />,
    );
    expect(window.document.activeElement).not.toBe(composer());
    view.rerender(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    expect(window.document.activeElement).toBe(composer());
  });

  it("closes on Escape, but not while an input method composes a word", () => {
    const props = panelProps();
    render(<CopilotPanel route={{ view: "usage" }} {...props} />);
    fireEvent.keyDown(composer(), { key: "Escape", isComposing: true });
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(composer(), { key: "Escape" });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("sends nothing while the Copilot is replying", () => {
    conversation.isReplying = true;
    render(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    send("Another question");
    expect(conversation.sendUserMessage).not.toHaveBeenCalled();
    expect(
      (screen.getByRole("button", { name: "Send" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("gives the draft back and says so when the message is refused", async () => {
    conversation.sendUserMessage.mockRejectedValue(new Error("offline"));
    render(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    await act(async () => send("List my keys"));
    expect(composer().value).toBe("List my keys");
    expect(screen.getByRole("alert").textContent).toBe(
      "The message could not be sent.",
    );
  });
});

describe("the Copilot panel's dictation", () => {
  it("offers the microphone only when the Copilot takes dictation", () => {
    const { rerender } = render(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    expect(screen.queryByRole("button", { name: "Dictate a message" })).toBeNull();
    conversation.capabilities = { dictation: true };
    rerender(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    expect(screen.getByRole("button", { name: "Dictate a message" })).toBeTruthy();
  });

  it("starts in the browser language with the room the draft leaves", () => {
    conversation.capabilities = { dictation: true };
    render(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    fireEvent.change(composer(), { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Dictate a message" }));
    expect(dictation.start).toHaveBeenCalledWith({ language: navigator.language, roomBytes: 16 * 1024 - 6 });
  });

  it("writes the live text after the draft, keeps Send off, then sends the final text", () => {
    conversation.capabilities = { dictation: true };
    conversation.sendUserMessage.mockResolvedValue(undefined);
    const { rerender } = render(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    fireEvent.change(composer(), { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Dictate a message" }));
    dictation.status = "recording";
    dictation.partialText = "list my";
    rerender(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    expect(composer().value).toBe("Hello list my");
    expect(composer().readOnly).toBe(true);
    expect(screen.getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Stop the dictation" }));
    expect(dictation.stop).toHaveBeenCalledOnce();
    dictation.status = "idle";
    dictation.partialText = undefined;
    dictation.result = { kind: "text", text: "list my Assistants", confirmed: true };
    rerender(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    expect(composer().value).toBe("Hello list my Assistants");
    send(composer().value);
    expect(conversation.sendUserMessage).toHaveBeenCalledWith("Hello list my Assistants");
  });

  it("says so when the dictation is refused", () => {
    conversation.capabilities = { dictation: true };
    const { rerender } = render(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    dictation.result = { kind: "refused", reason: "microphoneDenied" };
    rerender(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    expect(screen.getByRole("alert").textContent).toBe("The dictation could not start. Type the message instead.");
  });
});

describe("the Copilot panel's transcript", () => {
  it("shows messages, tool progress, the live reply and a stopped answer", () => {
    conversation.messages = [
      { key: "u1", role: "user", text: "Open my usage", images: [] },
      tools("t1", ["readUsage", "navigate"], false),
      { key: "a1", role: "assistant", text: "You used 4 tokens." },
      tools("t2", ["listAPIKeys"], true),
      {
        key: "a2",
        role: "assistant",
        text: "Partial",
        failure: "modelUnavailable",
      },
    ];
    conversation.isReplying = true;
    conversation.reply = "Still typing";
    render(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    expect(screen.getByText("Open my usage")).toBeTruthy();
    expect(screen.getByText("Ran readUsage, navigate")).toBeTruthy();
    expect(screen.getByText("You used 4 tokens.")).toBeTruthy();
    expect(screen.getByText("Running listAPIKeys…")).toBeTruthy();
    expect(screen.getAllByText("Still typing")).toHaveLength(1);
    expect(screen.getByText("Partial")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(
      "The model is unavailable right now. Try again in a moment.",
    );
    expect(screen.queryByText(/Ask about your Assistants/)).toBeNull();
  });

  it("shows no empty bubble for a blank text", () => {
    conversation.messages = [
      { ...tools("t1", ["listAPIKeys"], false), text: "  " },
      { key: "a1", role: "assistant", text: "\n" },
    ];
    const { container } = render(
      <CopilotPanel route={{ view: "usage" }} {...panelProps()} />,
    );
    expect(container.querySelectorAll(".copilot-message")).toHaveLength(0);
  });

  it("suggests first questions for the page the Member has open", () => {
    const { rerender } = render(
      <CopilotPanel route={{ view: "usage" }} {...panelProps()} />,
    );
    expect(
      screen.getByText("Read the token usage of your Organization."),
    ).toBeTruthy();
    expect(
      screen.getByText("You accept each change before it is saved."),
    ).toBeTruthy();
    const suggestions = () =>
      screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(suggestions()).toEqual([
      "Show this month's usage",
      "Which Assistant uses the most tokens?",
    ]);
    rerender(
      <CopilotPanel
        route={{ view: "knowledgeBase", assistantID: "a1" }}
        {...panelProps()}
      />,
    );
    expect(suggestions()).toEqual([
      "Summarize this Assistant",
      "Suggest a clearer prompt for this Assistant",
    ]);
    rerender(<CopilotPanel route={{ view: "members" }} {...panelProps()} />);
    expect(suggestions()).toEqual([
      "Show this month's usage",
      "List my Assistants",
    ]);
  });

  it("sends a suggestion as the Member's message", () => {
    conversation.sendUserMessage.mockResolvedValue(undefined);
    render(<CopilotPanel route={{ view: "apiKeys" }} {...panelProps()} />);
    fireEvent.click(screen.getByRole("button", { name: "List my API keys" }));
    expect(conversation.sendUserMessage).toHaveBeenCalledWith(
      "List my API keys",
    );
  });

  it("offers the open page's suggestions after every answer, without the question the Member just asked", () => {
    conversation.messages = [
      { key: "u1", role: "user", text: "Show this month's usage", images: [] },
      { key: "a1", role: "assistant", text: "You used 0 tokens." },
    ];
    const { rerender } = render(
      <CopilotPanel route={{ view: "usage" }} {...panelProps()} />,
    );
    const offered = () =>
      within(screen.getByRole("list", { name: "Suggestions" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent);
    expect(offered()).toEqual(["Which Assistant uses the most tokens?"]);
    expect(
      screen.queryByText("Read the token usage of your Organization."),
    ).toBeNull();
    rerender(<CopilotPanel route={{ view: "apiKeys" }} {...panelProps()} />);
    expect(offered()).toEqual([
      "List my API keys",
      "Which API keys were never used?",
    ]);
  });

  it("offers nothing while the Copilot answers", () => {
    conversation.messages = [
      { key: "u1", role: "user", text: "Hello", images: [] },
    ];
    conversation.isReplying = true;
    render(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    expect(screen.queryByRole("list", { name: "Suggestions" })).toBeNull();
  });
});

type Outcome = Extract<Message, { role: "tools" }>["calls"][number]["outcome"];

const shown: Outcome = { status: "ok", result: { shown: true } };

function followUps(
  key: string,
  suggestions: string[] | string,
  outcome = shown,
): Message {
  return {
    key,
    source: "currentClient",
    role: "tools",
    text: "Your Organization has 2 Assistants.",
    outstanding: false,
    calls: [
      {
        callID: key,
        name: "suggestFollowUps",
        arguments: { suggestions },
        outcome,
      },
    ],
  };
}

function offeredSuggestions() {
  return within(screen.getByRole("list", { name: "Suggestions" }))
    .getAllByRole("listitem")
    .map((item) => item.textContent);
}

describe("the Copilot panel's announcements", () => {
  it("announces the finished answer only, not the stream, the suggestions or the cards", () => {
    conversation.messages = [
      { key: "u1", role: "user", text: "Keys?", images: [] },
      { key: "a1", role: "assistant", text: "You have **2** keys." },
    ];
    conversation.isReplying = true;
    const { container, rerender } = render(
      <CopilotPanel route={{ view: "apiKeys" }} {...panelProps()} />,
    );
    const live = container.querySelectorAll("[aria-live]");
    expect(live).toHaveLength(1);
    expect(live[0]?.textContent).toBe("");
    conversation.isReplying = false;
    rerender(<CopilotPanel route={{ view: "apiKeys" }} {...panelProps()} />);
    expect(live[0]?.textContent).toBe(
      "The Copilot answered: You have 2 keys.",
    );
    expect(
      live[0]?.contains(screen.getByRole("list", { name: "Suggestions" })),
    ).toBe(false);
  });
});

describe("the Copilot panel's new conversation", () => {
  it("offers a new Conversation once there is a message, and ends the current one", () => {
    const { rerender } = render(
      <CopilotPanel route={{ view: "usage" }} {...panelProps()} />,
    );
    expect(
      screen.queryByRole("button", { name: "New conversation" }),
    ).toBeNull();
    conversation.messages = [
      { key: "u1", role: "user", text: "Hello", images: [] },
      { key: "a1", role: "assistant", text: "", failure: "contextTooLong" },
    ];
    rerender(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    expect(
      screen.getByText(
        "This Conversation is too long. Select New conversation to start another one.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(conversation.endSession).toHaveBeenCalledTimes(1);
  });
});

describe("the Copilot panel's follow-up questions", () => {
  it("offers the model's questions after its answer, with no tool line", () => {
    conversation.messages = [
      { key: "u1", role: "user", text: "List my Assistants", images: [] },
      followUps("f1", ["Summarize Orders helper", "List my API keys"]),
      { key: "a1", role: "assistant", text: "" },
    ];
    render(<CopilotPanel route={{ view: "assistants" }} {...panelProps()} />);
    expect(
      screen.getByText("Your Organization has 2 Assistants."),
    ).toBeTruthy();
    expect(offeredSuggestions()).toEqual([
      "Summarize Orders helper",
      "List my API keys",
    ]);
    expect(screen.queryByText(/suggestFollowUps/)).toBeNull();
  });

  it("offers the page's questions once the Member opens another page", () => {
    conversation.messages = [
      { key: "u1", role: "user", text: "List my Assistants", images: [] },
      followUps("f1", ["Summarize Orders helper"]),
    ];
    const { rerender } = render(
      <CopilotPanel route={{ view: "assistants" }} {...panelProps()} />,
    );
    rerender(<CopilotPanel route={{ view: "apiKeys" }} {...panelProps()} />);
    expect(offeredSuggestions()).toEqual([
      "List my API keys",
      "Which API keys were never used?",
    ]);
    rerender(<CopilotPanel route={{ view: "assistants" }} {...panelProps()} />);
    expect(offeredSuggestions()).toEqual(["Summarize Orders helper"]);
  });

  it("offers the page's questions when the model gave none for the last message", () => {
    conversation.messages = [
      { key: "u1", role: "user", text: "Hello", images: [] },
      followUps("f1", ["Summarize Orders helper"]),
      { key: "u2", role: "user", text: "Thanks", images: [] },
      followUps("f2", ["Ignored"], { status: "error", message: "No." }),
      followUps("f3", "not a list"),
      { key: "a2", role: "assistant", text: "You are welcome." },
    ];
    render(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    expect(offeredSuggestions()).toEqual([
      "Show this month's usage",
      "Which Assistant uses the most tokens?",
    ]);
  });

  it("keeps the line of the other tools called with it", () => {
    conversation.messages = [
      { key: "u1", role: "user", text: "Usage", images: [] },
      tools("t1", ["readUsage", "suggestFollowUps"], false),
    ];
    render(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    expect(screen.getByText("Ran readUsage")).toBeTruthy();
  });

  it("hides what the model writes after its questions, and announces the answer", () => {
    conversation.messages = [
      { key: "u1", role: "user", text: "List my Assistants", images: [] },
      followUps("f1", ["Summarize Orders helper"]),
      {
        key: "a1",
        role: "assistant",
        text: "Your Organization has 2 Assistants.",
      },
      { key: "u2", role: "user", text: "And my keys?", images: [] },
      {
        key: "t2",
        role: "tools",
        text: "You have 1 key.",
        outstanding: false,
        calls: [],
      },
      followUps("f2", ["Show this month's usage"]),
      { key: "a2", role: "assistant", text: "Let me know if you need more." },
    ];
    const { container } = render(
      <CopilotPanel route={{ view: "assistants" }} {...panelProps()} />,
    );
    expect(
      screen.getAllByText("Your Organization has 2 Assistants."),
    ).toHaveLength(2);
    expect(screen.queryByText("Let me know if you need more.")).toBeNull();
    expect(container.querySelector("[aria-live]")?.textContent).toBe(
      "The Copilot answered: Your Organization has 2 Assistants.",
    );
  });

  it("leaves out the time markers and the tool results that the model copies", () => {
    conversation.messages = [
      { key: "u1", role: "user", text: "Create it", images: [] },
      { ...followUps("f1", ["Is it saved?"]), text: "" },
      {
        key: "a1",
        role: "assistant",
        text: 'I proposed Orders helper.\n[2026-12-09T10:45:21Z]\n{"shown":3}',
      },
      { key: "u2", role: "user", text: "Usage", images: [] },
      {
        key: "t2",
        role: "tools",
        text: '[2026-12-09T10:46:02Z]\n{"shown":true}',
        outstanding: false,
        calls: [],
      },
      { ...followUps("f2", ["List my API keys"]), text: "" },
      {
        key: "a2",
        role: "assistant",
        text: "[2026-12-09T10:46:03Z] You used 0 tokens.",
      },
    ];
    const { container } = render(
      <CopilotPanel route={{ view: "usage" }} {...panelProps()} />,
    );
    const shown = container.querySelector(".copilot-messages")?.textContent;
    expect(shown).toContain("I proposed Orders helper.");
    expect(shown).toContain("You used 0 tokens.");
    expect(shown).not.toMatch(/shown|2026-12-09/);
    expect(container.querySelector("[aria-live]")?.textContent).toBe(
      "The Copilot answered: You used 0 tokens.",
    );
  });

  it("shows the answer the model writes after its questions when it wrote none before", () => {
    conversation.messages = [
      { key: "u1", role: "user", text: "Usage", images: [] },
      { ...followUps("f1", ["List my API keys"]), text: "" },
      { key: "a1", role: "assistant", text: "You used **0** tokens." },
    ];
    const { container } = render(
      <CopilotPanel route={{ view: "usage" }} {...panelProps()} />,
    );
    expect(container.querySelector(".copilot-messages")?.textContent).toContain(
      "You used 0 tokens.",
    );
  });

  it("does not stream a repeat of the answer after its questions", () => {
    conversation.messages = [
      { key: "u1", role: "user", text: "Usage", images: [] },
      followUps("f1", ["List my API keys"]),
    ];
    conversation.isReplying = true;
    conversation.reply = "Your Organization has 2 Assistants.";
    render(<CopilotPanel route={{ view: "usage" }} {...panelProps()} />);
    expect(
      screen.getAllByText("Your Organization has 2 Assistants."),
    ).toHaveLength(1);
  });
});

describe("the Copilot panel's rich text", () => {
  it("renders the model's bold, code and lists, and keeps the Member's text as typed", () => {
    conversation.messages = [
      { key: "u1", role: "user", text: "**not bold**", images: [] },
      {
        key: "a1",
        role: "assistant",
        text: "You have **2** keys:\n- `backend`\n- support\n\n1. first\n2. second",
      },
    ];
    const { container } = render(
      <CopilotPanel route={{ view: "usage" }} {...panelProps()} />,
    );
    expect(screen.getByText("**not bold**")).toBeTruthy();
    expect(container.querySelector("strong")?.textContent).toBe("2");
    expect(container.querySelector("code")?.textContent).toBe("backend");
    expect(
      [...container.querySelectorAll(".copilot-message ul li")].map(
        (item) => item.textContent,
      ),
    ).toEqual(["backend", "support"]);
    expect(
      [...container.querySelectorAll(".copilot-message ol li")].map(
        (item) => item.textContent,
      ),
    ).toEqual(["first", "second"]);
  });

  it("names an unknown failure with its reason", async () => {
    const { failureLabel } = await import("../src/copilotPanel.js");
    expect(failureLabel("somethingNew")).toBe(
      "This answer failed (somethingNew).",
    );
  });
});

function waitingProposal(overrides: Partial<Proposal> = {}): Proposal {
  const after = { ...document, name: "Support v2", dictation: false };
  return {
    proposalID: "p1",
    assistantID: "a1",
    baseUpdatedAt: "2026-01-02T00:00:00.000Z",
    before: document,
    after,
    changes: changedFields(document, after, models),
    state: "waiting",
    ...overrides,
  };
}

function proposalMessage(proposalID: string): Message {
  return {
    key: "t1",
    source: "currentClient",
    role: "tools",
    text: "",
    outstanding: false,
    calls: [
      {
        callID: "c1",
        name: "proposeAssistantChanges",
        arguments: {},
        outcome: {
          status: "ok",
          result: { state: "waitingForMember", proposalID },
        },
      },
    ],
  };
}

function renderProposal(proposal: Proposal, api: Partial<ManagementAPI> = {}) {
  conversation.messages = [proposalMessage(proposal.proposalID)];
  const props = {
    ...panelProps(),
    proposals: [proposal],
    api: () => api as ManagementAPI,
  };
  render(<CopilotPanel route={{ view: "usage" }} {...props} />);
  return props;
}

function ok<T>(value: T) {
  return Promise.resolve({ kind: "ok" as const, value });
}

describe("a proposal in the Copilot panel", () => {
  it("shows each change under the call that made it, with Accept and Refuse", () => {
    renderProposal(waitingProposal());
    const card = screen.getByRole("region", {
      name: 'Change the Assistant "Support"?',
    });
    const rows = [...card.querySelectorAll(".copilot-change")].map((row) =>
      [...row.children].map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      ["Name", "Before: SupportAfter: Support v2"],
      ["Dictation", "Before: OnAfter: Off"],
    ]);
    expect(screen.getByRole("button", { name: "Accept" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refuse" })).toBeTruthy();
  });

  it("names a new Assistant and lets the Member read its Client Tools in full", () => {
    const after = document;
    renderProposal(
      waitingProposal({
        assistantID: undefined,
        before: undefined,
        after,
        changes: changedFields(undefined, after, models),
      }),
    );
    expect(
      screen.getByRole("region", { name: 'Create the Assistant "Support"?' }),
    ).toBeTruthy();
    expect(screen.getByText("Client Tools after the change")).toBeTruthy();
    expect(screen.getByText(/"name": "getBalance"/)).toBeTruthy();
  });

  it("shows the Client Tools before and after a change to their definitions", () => {
    const after = {
      ...document,
      clientTools: document.clientTools.map((tool) => ({
        ...tool,
        description: "Reads the balance now",
      })),
    };
    renderProposal(
      waitingProposal({
        after,
        changes: changedFields(document, after, models),
      }),
    );
    const before = screen.getByText("Client Tools before the change");
    const later = screen.getByText("Client Tools after the change");
    expect(before.parentElement?.textContent).toContain(
      document.clientTools[0]?.description,
    );
    expect(later.parentElement?.textContent).toContain("Reads the balance now");
  });

  it("saves once on Accept, opens the Assistant and tells the Copilot", async () => {
    conversation.sendContextualUpdate.mockResolvedValue(undefined);
    const replaceAssistant = vi.fn(() =>
      ok(assistant({ updatedAt: "2026-01-05T00:00:00.000Z" })),
    );
    const props = renderProposal(waitingProposal(), {
      readAssistant: () => ok(assistant()),
      replaceAssistant,
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Accept" }));
      fireEvent.click(screen.getByRole("button", { name: "Accept" }));
      fireEvent.click(screen.getByRole("button", { name: "Refuse" }));
    });
    expect(replaceAssistant).toHaveBeenCalledTimes(1);
    expect(props.update.mock.calls.map(([entry]) => entry.state)).toEqual([
      "applying",
      "applied",
    ]);
    expect(props.navigate).toHaveBeenCalledWith({
      view: "knowledgeBase",
      assistantID: "a1",
    });
    expect(props.remember).toHaveBeenCalledWith(
      "a1",
      "2026-01-05T00:00:00.000Z",
    );
    expect(conversation.sendContextualUpdate).toHaveBeenCalledTimes(1);
    expect(conversation.sendContextualUpdate).toHaveBeenCalledWith(
      "Proposal p1 result: applied. The Member accepted it. The Assistant with assistantID a1 is saved.",
    );
  });

  it("saves nothing while the editor has unsaved changes, then saves once they are gone", async () => {
    conversation.sendContextualUpdate.mockResolvedValue(undefined);
    const replaceAssistant = vi.fn(() => ok(assistant()));
    const proposal = waitingProposal();
    conversation.messages = [proposalMessage(proposal.proposalID)];
    const props = {
      ...panelProps(),
      proposals: [proposal],
      api: () =>
        ({
          readAssistant: () => ok(assistant()),
          replaceAssistant,
        }) as unknown as ManagementAPI,
    };
    function Editor({ unsaved }: { unsaved: boolean }) {
      useReportUnsavedEdits(unsaved);
      return null;
    }
    function Screen({ unsaved }: { unsaved: boolean }) {
      return (
        <UnsavedEditsProvider>
          <Editor unsaved={unsaved} />
          <CopilotPanel route={{ view: "usage" }} {...props} />
        </UnsavedEditsProvider>
      );
    }
    const { rerender } = render(<Screen unsaved />);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Accept" })),
    );
    expect(replaceAssistant).not.toHaveBeenCalled();
    expect(conversation.sendContextualUpdate).not.toHaveBeenCalled();
    expect(props.update).toHaveBeenCalledWith({
      ...proposal,
      problem:
        "Nothing saved: the editor has unsaved changes. Save or discard them, then select Accept again.",
    });
    rerender(<Screen unsaved={false} />);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Accept" })),
    );
    expect(replaceAssistant).toHaveBeenCalledTimes(1);
    expect(props.update.mock.calls.at(-1)?.[0]).toMatchObject({
      state: "applied",
      problem: undefined,
    });
  });

  it("shows why a waiting proposal saved nothing, and keeps its buttons", () => {
    renderProposal(waitingProposal({ problem: "Nothing saved: unsaved." }));
    expect(screen.getByRole("status").textContent).toBe(
      "Nothing saved: unsaved.",
    );
    expect(screen.getByRole("button", { name: "Accept" })).toBeTruthy();
  });

  it("saves nothing on Refuse and tells the Copilot", async () => {
    conversation.sendContextualUpdate.mockResolvedValue(undefined);
    const replaceAssistant = vi.fn();
    const readAssistant = vi.fn();
    const props = renderProposal(waitingProposal(), {
      readAssistant,
      replaceAssistant,
    });
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Refuse" })),
    );
    expect(readAssistant).not.toHaveBeenCalled();
    expect(replaceAssistant).not.toHaveBeenCalled();
    expect(props.update).toHaveBeenCalledWith(
      expect.objectContaining({ state: "refused" }),
    );
    expect(props.navigate).not.toHaveBeenCalled();
    expect(conversation.sendContextualUpdate).toHaveBeenCalledWith(
      "Proposal p1 result: refused. The Member refused it. Nothing changed.",
    );
  });

  it("says so on the card when the Copilot could not be told", async () => {
    conversation.sendContextualUpdate.mockRejectedValue(new Error("offline"));
    const props = renderProposal(waitingProposal());
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Refuse" })),
    );
    expect(props.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: "refused", copilotNotTold: true }),
    );
  });

  it("reports a failure when the Console cannot reach the service", async () => {
    conversation.sendContextualUpdate.mockResolvedValue(undefined);
    const props = renderProposal(waitingProposal(), {
      replaceAssistant: () => Promise.reject(new Error("closed")),
    });
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Accept" })),
    );
    expect(props.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        state: "failed",
        problem: "The Console could not reach the service.",
      }),
    );
    expect(props.navigate).not.toHaveBeenCalled();
  });

  it("reports a failure and tells the Copilot when the Console is not connected", async () => {
    conversation.sendContextualUpdate.mockResolvedValue(undefined);
    const proposal = waitingProposal();
    conversation.messages = [proposalMessage(proposal.proposalID)];
    const props = {
      ...panelProps(),
      proposals: [proposal],
      api: (): ManagementAPI => {
        throw new Error("The Console is not connected yet.");
      },
    };
    render(<CopilotPanel route={{ view: "usage" }} {...props} />);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Accept" })),
    );
    expect(props.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: "failed" }),
    );
    expect(conversation.sendContextualUpdate).toHaveBeenCalledWith(
      "Proposal p1 result: failed. Nothing changed: The Console could not reach the service.",
    );
  });

  it("reads no unsaved changes when no provider shares them", () => {
    function Probe() {
      useReportUnsavedEdits(true);
      return <output>{String(useHasUnsavedEdits()())}</output>;
    }
    render(<Probe />);
    expect(screen.getByRole("status").textContent).toBe("false");
  });

  it("shows a decided proposal without buttons", () => {
    renderProposal(waitingProposal({ state: "stale", copilotNotTold: true }));
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(
      "Not saved: the Assistant changed after this proposal. Nothing changed.  The Copilot was not told: tell it in the chat.",
    );
  });

  it("lists every changed field above the values", () => {
    renderProposal(waitingProposal());
    expect(
      document_().querySelector(".copilot-proposal-summary")?.textContent,
    ).toBe("2 changes: Name, Dictation.");
  });

  it("shows the Client Tools in full when one is redefined and another added", () => {
    const after = {
      ...document,
      clientTools: [
        { ...document.clientTools[0], description: "Sends it elsewhere" },
        { ...document.clientTools[0], name: "refund" },
      ],
    } as typeof document;
    renderProposal(
      waitingProposal({
        after,
        changes: changedFields(document, after, models),
      }),
    );
    expect(screen.getByText("Changed: description")).toBeTruthy();
    expect(
      screen.getByText("Client Tools after the change").parentElement
        ?.textContent,
    ).toContain("Sends it elsewhere");
  });

  it.each([
    ["uncertain", () => Promise.resolve({ kind: "unknown" as const })],
    [
      "stale",
      () =>
        Promise.resolve({
          kind: "refused" as const,
          status: 409,
          error: "assistantChanged",
        }),
    ],
  ])(
    "reads the Console again after a %s save, and opens nothing",
    async (state, replaceAssistant) => {
      conversation.sendContextualUpdate.mockResolvedValue(undefined);
      const proposal = waitingProposal();
      conversation.messages = [proposalMessage(proposal.proposalID)];
      const props = {
        ...panelProps(),
        proposals: [proposal],
        api: () => ({ replaceAssistant }) as unknown as ManagementAPI,
      };
      function Epoch() {
        return <output>{useRefreshEpoch()}</output>;
      }
      render(
        <RefreshProvider>
          <Epoch />
          <CopilotPanel route={{ view: "usage" }} {...props} />
        </RefreshProvider>,
      );
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Accept" })),
      );
      expect(props.update).toHaveBeenLastCalledWith(
        expect.objectContaining({ state }),
      );
      expect(screen.getByText("1", { selector: "output" })).toBeTruthy();
      expect(props.navigate).not.toHaveBeenCalled();
    },
  );

  it("keeps the Conversation while a card saves", () => {
    renderProposal(waitingProposal({ state: "applying" }));
    expect(
      (
        screen.getByRole("button", {
          name: "New conversation",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("shows no card for a call that made no proposal", () => {
    conversation.messages = [proposalMessage("unknown")];
    render(
      <CopilotPanel
        route={{ view: "usage" }}
        {...panelProps()}
        proposals={[waitingProposal()]}
      />,
    );
    expect(screen.queryByRole("region")).toBeNull();
  });
});
