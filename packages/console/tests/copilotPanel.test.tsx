import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@usewisp/embed-react/conversationStore";

const conversation = vi.hoisted(() => ({
  messages: [] as unknown[],
  reply: "",
  isReplying: false,
  sendUserMessage: vi.fn(),
}));

vi.mock("@usewisp/embed-react/useConversation", () => ({
  useConversation: () => ({
    status: "connected",
    messages: conversation.messages,
    reply: conversation.reply,
    isReplying: conversation.isReplying,
    conversationID: "c1",
    startSession: () => undefined,
    sendUserMessage: conversation.sendUserMessage,
  }),
}));

Element.prototype.scrollIntoView = () => undefined;

const { CopilotPanel } = await import("../src/copilotPanel.js");

afterEach(() => {
  cleanup();
  conversation.messages = [];
  conversation.reply = "";
  conversation.isReplying = false;
  conversation.sendUserMessage.mockReset();
});

function composer(): HTMLInputElement {
  return screen.getByRole("textbox", { name: "Message to the Copilot" });
}

function send(text: string): void {
  fireEvent.change(composer(), { target: { value: text } });
  fireEvent.submit(composer().closest("form") as HTMLFormElement);
}

function tools(key: string, names: string[], outstanding: boolean): Message {
  return {
    key,
    role: "tools",
    text: "",
    outstanding,
    calls: names.map((name) => ({ callID: name, name, arguments: {} })),
  };
}

describe("the Copilot panel's composer", () => {
  it("sends the trimmed message once and ignores a blank one", () => {
    conversation.sendUserMessage.mockResolvedValue(undefined);
    render(<CopilotPanel onClose={vi.fn()} />);
    send("   ");
    expect(conversation.sendUserMessage).not.toHaveBeenCalled();
    send("  Show me the usage  ");
    expect(conversation.sendUserMessage).toHaveBeenCalledTimes(1);
    expect(conversation.sendUserMessage).toHaveBeenCalledWith(
      "Show me the usage",
    );
    expect(composer().value).toBe("");
  });

  it("sends nothing while the Copilot is replying", () => {
    conversation.isReplying = true;
    render(<CopilotPanel onClose={vi.fn()} />);
    send("Another question");
    expect(conversation.sendUserMessage).not.toHaveBeenCalled();
    expect(
      (screen.getByRole("button", { name: "Send" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("gives the draft back and says so when the message is refused", async () => {
    conversation.sendUserMessage.mockRejectedValue(new Error("offline"));
    render(<CopilotPanel onClose={vi.fn()} />);
    await act(async () => send("List my keys"));
    expect(composer().value).toBe("List my keys");
    expect(screen.getByRole("alert").textContent).toBe(
      "The message could not be sent.",
    );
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
    render(<CopilotPanel onClose={vi.fn()} />);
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
    const { container } = render(<CopilotPanel onClose={vi.fn()} />);
    expect(container.querySelectorAll(".copilot-message")).toHaveLength(0);
  });

  it("invites a first question when the Conversation is empty", () => {
    render(<CopilotPanel onClose={vi.fn()} />);
    expect(screen.getByText(/Ask about your Assistants/)).toBeTruthy();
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
    const { container } = render(<CopilotPanel onClose={vi.fn()} />);
    expect(screen.getByText("**not bold**")).toBeTruthy();
    expect(container.querySelector("strong")?.textContent).toBe("2");
    expect(container.querySelector("code")?.textContent).toBe("backend");
    expect(
      [...container.querySelectorAll("ul li")].map((item) => item.textContent),
    ).toEqual(["backend", "support"]);
    expect(
      [...container.querySelectorAll("ol li")].map((item) => item.textContent),
    ).toEqual(["first", "second"]);
  });

  it("names an unknown failure with its reason", async () => {
    const { failureLabel } = await import("../src/copilotPanel.js");
    expect(failureLabel("somethingNew")).toBe(
      "This answer failed (somethingNew).",
    );
  });
});
