import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { entry, json, record, sse, started } from "../../sdk/tests/helpers/scripted.js";
import { CommandBar, CommandBarRoot } from "../examples/commandBar.js";
import { fakeService, frames, gate, heldStream } from "./helpers.js";
import type { Answer, FakeService } from "./helpers.js";
import { completed, existingID } from "./sessionHelpers.js";

const connection = vi.hoisted(() => ({ fetch: undefined as typeof fetch | undefined, tokens: 0 }));

vi.mock("@usewisp/embed-react/conversationProvider", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/conversationProvider.js")>();
  function ConversationProvider(props: ComponentProps<typeof real.ConversationProvider>) {
    const getSessionToken = async () => {
      connection.tokens += 1;
      return { token: "wst_test", expiresIn: 900 };
    };
    return <real.ConversationProvider {...props} serviceURL="http://127.0.0.1:8787" getSessionToken={getSessionToken} fetch={connection.fetch} verification="off" />;
  }
  return { ConversationProvider };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  connection.tokens = 0;
});

const earlier = [entry(1, "t0", { kind: "endUserMessage", text: "Where is my order?" }), entry(2, "t0", { kind: "assistantMessage", text: "It ships on Monday." })];
const listed = (conversationIDs: string[]) => () => json({ conversations: conversationIDs.map((conversationID) => ({ conversationID, title: "Earlier", createdAt: "x", lastMessageAt: "x" })) });
const lists = (service: FakeService) => service.requests.filter((request) => request.method === "GET" && request.path.endsWith("/conversations"));
const turns = (service: FakeService) => service.requests.filter((request) => request.method === "POST" && request.path.endsWith("/turns"));

function shop(reads: Answer[] = []) {
  const service = fakeService();
  connection.fetch = service.fetch;
  service.reads.push(...reads);
  for (let index = 0; index < 20; index += 1) {
    service.reads.push(() => json(record(earlier)));
  }
  return service;
}

function Page(props: { name: string }) {
  if (props.name === "Checkout") {
    return <main>{props.name}</main>;
  }
  return (
    <>
      <header>
        <CommandBar />
      </header>
      <main>{props.name}</main>
    </>
  );
}

function Shop(props: { endUserID?: string; assistantID?: string; page?: string }) {
  const page = props.page ?? "Lenses";
  return (
    <CommandBarRoot endUserID={props.endUserID ?? "ada"} assistantID={props.assistantID ?? "a"}>
      <Page key={page} name={page} />
    </CommandBarRoot>
  );
}

const input = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Ask the assistant" });
const toggle = () => screen.getByRole("button", { name: "Conversation" });
const panel = () => document.getElementById(toggle().getAttribute("aria-controls") ?? "");
const panelText = () => [...(panel()?.querySelectorAll("p, li") ?? [])].map((element) => element.textContent ?? "");

function ask(text: string) {
  fireEvent.change(input(), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
}

describe("the command bar example", () => {
  it("sends nothing before the first question, then reopens the latest Conversation and answers in the header's panel", async () => {
    const service = shop();
    service.others.push(listed([existingID]));
    service.turns.push(() => sse([started("t1"), ...completed("Your lens fits.")]));
    render(<Shop />);
    expect([service.requests, connection.tokens, panel()?.hidden, toggle().getAttribute("aria-expanded")]).toEqual([[], 0, true, "false"]);
    ask("Does the 50 mm lens fit my camera?");
    expect([input().value, panel()?.hidden, toggle().getAttribute("aria-expanded")]).toEqual(["", false, "true"]);
    await waitFor(() => expect(turns(service)).toHaveLength(1));
    expect([lists(service).length, turns(service)[0]?.path]).toEqual([1, expect.stringContaining(existingID)]);
    await waitFor(() => expect(panelText()).toContain("It ships on Monday."));
    expect(connection.tokens).toBe(1);
  });

  it("starts one new Conversation when the End User has none", async () => {
    const service = shop();
    service.others.push(listed([]));
    service.turns.push(() => sse([started("t1"), ...completed("Hello.")]));
    render(<Shop />);
    ask("Hello");
    await waitFor(() => expect(turns(service)).toHaveLength(1));
    expect([lists(service).length, turns(service)[0]?.path]).toEqual([1, expect.not.stringContaining(existingID)]);
  });

  it("holds a question typed during a reply, and sends it once the reply ends", async () => {
    const service = shop();
    const held = gate();
    service.others.push(listed([existingID]));
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Checking the mount" }, ...completed(".")]), held.opened, 2));
    service.turns.push(() => sse([started("t2"), ...completed("Yes, in stock.")]));
    render(<Shop />);
    ask("Does it fit?");
    await waitFor(() => expect(panelText()).toContain("Checking the mount"));
    ask("Is it in stock?");
    expect([screen.getByRole("status").textContent, input().value, screen.getByRole<HTMLButtonElement>("button", { name: "Ask" }).disabled]).toEqual(["Sends next: Is it in stock?", "", true]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(turns(service)).toHaveLength(1);
    held.open();
    await waitFor(() => expect(turns(service)).toHaveLength(2));
    expect(screen.queryByText(/Sends next/)).toBeNull();
  });

  it("holds a question asked while a reply found running in the reopened Conversation goes on", async () => {
    const answered = gate();
    const service = shop([
      () => {
        answered.open();
        return json(record(earlier, "00000000-0000-4000-8000-0000000000aa"));
      },
    ]);
    service.others.push(listed([existingID]));
    service.turns.push(() => sse([started("t1"), ...completed("Yes, in stock.")]));
    render(<Shop />);
    fireEvent.click(toggle());
    await act(async () => {
      await answered.opened;
    });
    ask("Is it in stock?");
    expect(screen.getByRole("status").textContent).toBe("Sends next: Is it in stock?");
    expect(turns(service)).toHaveLength(0);
    await waitFor(() => expect(turns(service)).toHaveLength(1), { timeout: 5000 });
    expect([screen.queryByText(/Sends next/), panelText()]).toEqual([null, expect.arrayContaining(["It ships on Monday."])]);
  });

  it("holds the first question, visibly, while the reopened Conversation loads and its running reply goes on", async () => {
    const service = shop([() => json(record(earlier, "00000000-0000-4000-8000-0000000000aa"))]);
    service.others.push(listed([existingID]));
    service.turns.push(() => sse([started("t1"), ...completed("Yes, in stock.")]));
    render(<Shop />);
    ask("Is it in stock?");
    expect(screen.getByRole("status").textContent).toBe("Sends next: Is it in stock?");
    await waitFor(() => expect(service.requests.some((request) => request.path.endsWith(existingID))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([turns(service).length, screen.getByRole("status").textContent]).toEqual([0, "Sends next: Is it in stock?"]);
    await waitFor(() => expect(turns(service)).toHaveLength(1), { timeout: 5000 });
    expect(screen.queryByText(/Sends next/)).toBeNull();
  });

  it("drops a held question when the End User asks not to send it", async () => {
    const service = shop();
    const held = gate();
    service.others.push(listed([existingID]));
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Checking" }, ...completed(".")]), held.opened, 2));
    render(<Shop />);
    ask("Does it fit?");
    await waitFor(() => expect(panelText()).toContain("Checking"));
    ask("Is it in stock?");
    fireEvent.click(screen.getByRole("button", { name: "Do not send" }));
    expect(document.activeElement).toBe(input());
    held.open();
    await waitFor(() => expect(panelText()).toContain("Checking."));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([turns(service).length, screen.queryByText(/Sends next/)]).toEqual([1, null]);
  });

  it("keeps the provider and a streaming reply when navigation mounts the header again", async () => {
    const service = shop();
    const held = gate();
    service.others.push(listed([existingID]));
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Checking the mount" }, ...completed(" It fits.")]), held.opened, 2));
    const { rerender } = render(<Shop page="Lenses" />);
    ask("Does it fit?");
    await waitFor(() => expect(panelText()).toContain("Checking the mount"));
    const firstPanel = panel();
    rerender(<Shop page="Cameras" />);
    expect([screen.getByRole("main").textContent, panel() === firstPanel, panel()?.hidden]).toEqual(["Cameras", false, false]);
    await waitFor(() => expect(panelText()).toContain("Checking the mount"));
    held.open();
    await waitFor(() => expect(panelText()).toContain("Checking the mount It fits."));
    expect([connection.tokens, lists(service).length, turns(service).length]).toEqual([1, 1, 1]);
  });

  it("starts closed and empty for the next End User, and does not put the earlier question in their draft", async () => {
    const service = shop();
    const held = gate();
    service.others.push(listed([existingID]));
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Checking" }, ...completed(".")]), held.opened, 2));
    const { rerender } = render(<Shop endUserID="ada" />);
    ask("Does it fit?");
    await waitFor(() => expect(panelText()).toContain("Checking"));
    fireEvent.change(input(), { target: { value: "Half typed" } });
    rerender(<Shop endUserID="grace" />);
    expect([input().value, panel()?.hidden, panelText()]).toEqual(["", true, []]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(input().value).toBe("");
  });

  it("does not put a question back in the next End User's draft when their switch ends the list it waited for", async () => {
    const service = shop();
    const held = gate();
    service.others.push(async () => {
      await held.opened;
      return listed([existingID])();
    });
    const { rerender } = render(<Shop endUserID="ada" />);
    ask("Does it fit?");
    await waitFor(() => expect(lists(service)).toHaveLength(1));
    rerender(<Shop endUserID="grace" />);
    held.open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([input().value, turns(service).length]).toEqual(["", 0]);
  });

  it("starts closed and empty for another Assistant", async () => {
    const service = shop();
    service.others.push(listed([existingID]));
    const { rerender } = render(<Shop assistantID="a" />);
    fireEvent.click(toggle());
    fireEvent.change(input(), { target: { value: "Half typed" } });
    await waitFor(() => expect(connection.tokens).toBe(1));
    rerender(<Shop assistantID="b" />);
    expect([input().value, panel()?.hidden]).toEqual(["", true]);
    fireEvent.click(toggle());
    await waitFor(() => expect(connection.tokens).toBe(2));
  });

  it("starts a new Conversation when the list fails", async () => {
    const service = shop();
    service.others.push(() => Response.json({ error: "internalError" }, { status: 400 }));
    service.turns.push(() => sse([started("t1"), ...completed("Hello.")]));
    render(<Shop />);
    ask("Hello");
    await waitFor(() => expect(turns(service)).toHaveLength(1));
    expect(turns(service)[0]?.path).toEqual(expect.not.stringContaining(existingID));
  });

  it("puts a failed question back before a newer draft", async () => {
    const service = shop();
    const held = gate();
    service.others.push(listed([existingID]));
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Checking" }, { kind: "turn.failed", failure: { reason: "modelFailed" } }]), held.opened, 2));
    render(<Shop />);
    ask("Does it fit?");
    await waitFor(() => expect(panelText()).toContain("Checking"));
    fireEvent.change(input(), { target: { value: "Another question" } });
    held.open();
    await waitFor(() => expect(panelText()).toContain("The answer stopped before its end. Try again."));
    expect(input().value).toBe("Does it fit? Another question");
  });

  it("puts a held question back with a failed one, and sends neither again by itself", async () => {
    const service = shop();
    const held = gate();
    service.others.push(listed([existingID]));
    service.turns.push(() => heldStream(frames([{ kind: "turn.limit", scope: "endUserDay", retryAt: "2026-12-24T00:00:00.000Z" }]), held.opened, 0));
    render(<Shop />);
    ask("Does it fit?");
    await waitFor(() => expect(turns(service)).toHaveLength(1));
    ask("Is it in stock?");
    held.open();
    await waitFor(() => expect(input().value).toBe("Does it fit? Is it in stock?"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([turns(service).length, screen.queryByText(/Sends next/)]).toEqual([1, null]);
  });

  it("puts the question back in the draft when sending it again can help", async () => {
    const service = shop();
    service.others.push(listed([existingID]));
    service.turns.push(() => sse([started("t1"), { kind: "turn.failed", failure: { reason: "modelFailed" } }]));
    render(<Shop />);
    ask("Does it fit?");
    await waitFor(() => expect(input().value).toBe("Does it fit?"));
  });

  it("puts the question back in the draft when a limit refuses it", async () => {
    const service = shop();
    service.others.push(listed([existingID]));
    service.turns.push(() => sse([{ kind: "turn.limit", scope: "endUserDay", retryAt: "2026-12-24T00:00:00.000Z" }]));
    render(<Shop />);
    ask("Does it fit?");
    await waitFor(() => expect(input().value).toBe("Does it fit?"));
  });

  it("keeps the reply on a page without the header, and shows it again in the next header", async () => {
    const service = shop();
    const held = gate();
    service.others.push(listed([existingID]));
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Checking the mount" }, ...completed(" It fits.")]), held.opened, 2));
    const { rerender } = render(<Shop page="Lenses" />);
    ask("Does it fit?");
    await waitFor(() => expect(panelText()).toContain("Checking the mount"));
    rerender(<Shop page="Checkout" />);
    expect(screen.queryByRole("textbox")).toBeNull();
    held.open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    rerender(<Shop page="Cameras" />);
    await waitFor(() => expect(panelText()).toContain("Checking the mount It fits."));
    expect([panel()?.hidden, connection.tokens, turns(service).length]).toEqual([false, 1, 1]);
  });

  it("holds one question at a time, also when the form is submitted with Enter", async () => {
    const service = shop();
    const held = gate();
    service.others.push(listed([existingID]));
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Checking" }, ...completed(".")]), held.opened, 2));
    service.turns.push(() => sse([started("t2"), ...completed("Yes, in stock.")]));
    render(<Shop />);
    ask("Does it fit?");
    await waitFor(() => expect(panelText()).toContain("Checking"));
    ask("Is it in stock?");
    fireEvent.change(input(), { target: { value: "And the price?" } });
    fireEvent.submit(input());
    expect([screen.getByRole("status").textContent, input().value]).toEqual(["Sends next: Is it in stock?", "And the price?"]);
    held.open();
    await waitFor(() => expect(turns(service)).toHaveLength(2));
    await waitFor(() => expect(panelText()).toContain("Yes, in stock."));
  });

  it("refuses a CommandBar rendered outside CommandBarRoot", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(<CommandBar />)).toThrow("Render CommandBar inside CommandBarRoot.");
  });

  it("lists once and sends once under StrictMode", async () => {
    const service = shop();
    service.others.push(listed([existingID]));
    service.turns.push(() => sse([started("t1"), ...completed("Yes.")]));
    render(
      <StrictMode>
        <Shop />
      </StrictMode>,
    );
    ask("Does it fit?");
    await waitFor(() => expect(turns(service)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([lists(service).length, turns(service).length]).toEqual([1, 1]);
  });

  it("opens and hides the panel with its button and with Escape, with one Session Token", async () => {
    const service = shop();
    service.others.push(listed([]));
    render(<Shop />);
    fireEvent.click(toggle());
    expect([panel()?.hidden, toggle().getAttribute("aria-expanded")]).toEqual([false, "true"]);
    fireEvent.keyDown(input(), { key: "Escape", isComposing: true });
    expect(panel()?.hidden).toBe(false);
    fireEvent.keyDown(input(), { key: "Escape" });
    expect([panel()?.hidden, toggle().getAttribute("aria-expanded")]).toEqual([true, "false"]);
    fireEvent.click(toggle());
    fireEvent.click(toggle());
    expect(panel()?.hidden).toBe(true);
    await waitFor(() => expect(lists(service)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([connection.tokens, lists(service).length]).toEqual([1, 1]);
  });

  it("hides the panel on Escape from inside the transcript", async () => {
    const service = shop();
    service.others.push(listed([existingID]));
    render(<Shop />);
    fireEvent.click(toggle());
    await waitFor(() => expect(panelText()).toContain("It ships on Monday."));
    const transcript = panel()?.firstElementChild as HTMLElement;
    transcript.focus();
    expect(document.activeElement).toBe(transcript);
    fireEvent.keyDown(transcript, { key: "Escape" });
    expect([panel()?.hidden, toggle().getAttribute("aria-expanded"), document.activeElement === input()]).toEqual([true, "false", true]);
  });

  it("asks for nothing on a blank question", () => {
    const service = shop();
    render(<Shop />);
    fireEvent.change(input(), { target: { value: "   " } });
    fireEvent.submit(input());
    expect([service.requests, panel()?.hidden, screen.getByRole("status").textContent]).toEqual([[], true, ""]);
  });
});
