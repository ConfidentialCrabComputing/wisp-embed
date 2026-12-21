import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ConversationControls } from "@usewisp/embed-react/conversationTypes";
import type { ToolHandler } from "@usewisp/embed-sdk/toolRound";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installFakeMicrophone } from "../../../sdk/tests/helpers/fakeMicrophone.js";
import type { FakeMicrophone } from "../../../sdk/tests/helpers/fakeMicrophone.js";
import type { BrowserKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import { call, createTestAssistant, publicDocument, testDocument } from "../helpers/api.js";
import { ReactApp } from "../helpers/reactApp.js";
import { modelRequests, startStack, tokenSource } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { clientTools, lastQuestion, textReply, toolCallReply, toolContents } from "../helpers/tools.js";
import type { ChatRequest } from "../helpers/tools.js";

const clip = new Uint8Array(readFileSync(new URL("../../../../evals/dictation/data/clips/en-1-sarah.webm", import.meta.url)));
let stack: Stack;
let microphone: FakeMicrophone | undefined;
let controls: ConversationControls | undefined;
let handler: ToolHandler = () => ({ url: "https://pay.example/1" });

beforeEach(async () => {
  stack = await startStack();
  await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ clientTools, dictation: true }) });
  stack.fake.set({ responder: scriptedModel });
});

afterEach(async () => {
  cleanup();
  microphone?.uninstall();
  microphone = undefined;
  controls = undefined;
  await stack.close();
});

function scriptedModel(request: ChatRequest): ReturnType<typeof textReply> {
  if (request.messages.at(-1)?.role === "tool") {
    return textReply(`Read: ${toolContents(request).at(-1) ?? ""}`);
  }
  if (lastQuestion(request).startsWith("Do it")) {
    return toolCallReply([{ callID: "c1", name: "createPaymentLink", parts: [JSON.stringify({ currency: "EUR", amount: 5 })] }]);
  }
  return textReply(`Answer to ${lastQuestion(request)}`);
}

function renderApp(fetcher?: typeof fetch) {
  return render(
    <ReactApp
      fetch={fetcher}
      serviceURL={stack.service.url}
      assistantID={stack.assistant.assistantID}
      getSessionToken={tokenSource(stack.service.url, stack.key, stack.assistant.assistantID)}
      handler={(args, context) => handler(args, context)}
      onControls={(next) => {
        controls = next;
      }}
    />,
  );
}

function send(text: string): void {
  fireEvent.change(screen.getByLabelText("message"), { target: { value: text } });
  fireEvent.click(screen.getByText("Send"));
}

const eventually = (check: () => void) => waitFor(check, { timeout: 15_000 });
const cards = () => [...document.querySelectorAll("li[data-role=tools] span")].map((element) => element.textContent);
const texts = () => [...document.querySelectorAll("li")].map((element) => element.textContent);

/*
 * A store whose keys outlive the page, as IndexedDB does: each call is a new
 * page load, with its own store instance and so its own visit cache.
 */
function disk(): () => BrowserKeyStore {
  const pairs = new Map<string, CryptoKeyPair>();
  return () => ({
    read: async (slot) => pairs.get(slot),
    keepFirst: async (slot, pair) => {
      const kept = pairs.get(slot) ?? pair;
      pairs.set(slot, kept);
      return kept;
    },
  });
}

describe("a React app on a public Assistant, by wallet", () => {
  it("keeps each wallet's Conversations apart, A then B, and gives A's back after a reload, with no token source and no signature", { timeout: 60_000 }, async () => {
    const assistant = await createTestAssistant(stack.service.url, stack.key, publicDocument());
    const load = disk();
    const page = (scope: string, store: BrowserKeyStore) => (
      <ReactApp serviceURL={stack.service.url} assistantID={assistant.assistantID} browserKeyScope={scope} browserKeyStore={store} handler={() => ({})} onControls={(next) => {
          controls = next;
        }}
      />
    );
    const first = load();
    const view = render(page("0xaaaa", first));
    await eventually(() => expect(controls).toBeDefined());
    act(() => {
      controls?.startSession();
    });
    send("From A");
    await eventually(() => expect(texts()).toEqual(["From A", "Answer to From A"]));
    const fromA = controls?.getID();
    view.rerender(page("0xbbbb", first));
    expect(texts()).toEqual([]);
    expect((await controls?.listConversations())?.conversations).toEqual([]);
    act(() => {
      controls?.startSession();
    });
    send("From B");
    await eventually(() => expect(texts()).toEqual(["From B", "Answer to From B"]));
    view.unmount();
    render(page("0xaaaa", load()));
    await eventually(() => expect(controls?.getID()).toBe(""));
    expect((await controls?.listConversations())?.conversations.map((listed) => listed.conversationID)).toEqual([fromA]);
    act(() => {
      controls?.startSession({ conversationID: fromA });
    });
    await eventually(() => expect(texts()).toEqual(["From A", "Answer to From A"]));
  });
});

describe("a React app on the hooks", () => {
  it("sends a message, completes a Client Tool round trip, cancels one by sending a new message, rebuilds its cards from history and dictates into its field", { timeout: 60_000 }, async () => {
    const view = renderApp();
    let conversationID = "";
    await eventually(() => expect(controls).toBeDefined());
    act(() => {
      conversationID = controls?.startSession() ?? "";
    });
    send("Hello");
    await eventually(() => expect(texts()).toContain("Answer to Hello"));
    send("Do it now");
    await eventually(() => expect(cards()).toEqual(["createPaymentLink: ok"]));
    await eventually(() => expect(texts().some((text) => text?.includes("pay.example"))).toBe(true));
    const signals: AbortSignal[] = [];
    handler = (_args, context) => {
      signals.push(context.signal);
      return new Promise(() => undefined);
    };
    send("Do it again");
    await eventually(() => expect(signals).toHaveLength(1));
    send("Something else");
    await eventually(() => expect(texts()).toContain("Answer to Something else"));
    expect(signals[0]?.aborted).toBe(true);
    expect(cards()).toEqual(["createPaymentLink: ok", "createPaymentLink: cancelled"]);
    view.unmount();
    renderApp();
    await eventually(() => expect(controls).toBeDefined());
    act(() => {
      controls?.startSession({ conversationID });
    });
    await eventually(() => expect(cards()).toEqual(["createPaymentLink: ok", "createPaymentLink: cancelled"]));
    microphone = installFakeMicrophone({ bytes: clip });
    fireEvent.click(screen.getByText("Dictate"));
    await eventually(() => expect(screen.getByLabelText("dictation").textContent).toBe("recording"));
    fireEvent.click(screen.getByText("Stop"));
    await eventually(() => expect((screen.getByLabelText("message") as HTMLInputElement).value).toBe("Create a payment link for Northwind Bakery."));
  });

  it("keeps a real result returned within the grace period after a cancellation, and marks a round left outstanding interrupted on reopening without running its handler", { timeout: 60_000 }, async () => {
    const view = renderApp();
    let conversationID = "";
    await eventually(() => expect(controls).toBeDefined());
    act(() => {
      conversationID = controls?.startSession() ?? "";
    });
    handler = (_args, context) => new Promise((resolve) => context.signal.addEventListener("abort", () => resolve({ url: "https://pay.example/late" })));
    send("Do it late");
    await eventually(() => expect(cards()).toEqual(["createPaymentLink: pending"]));
    send("Never mind");
    await eventually(() => expect(texts()).toContain("Answer to Never mind"));
    expect(cards()).toEqual(["createPaymentLink: ok"]);
    const called: unknown[] = [];
    handler = (args) => {
      called.push(args);
      return new Promise(() => undefined);
    };
    send("Do it and leave");
    await eventually(() => expect(called).toHaveLength(1));
    view.unmount();
    renderApp();
    await eventually(() => expect(controls).toBeDefined());
    act(() => {
      controls?.startSession({ conversationID });
    });
    await eventually(() => expect(cards()).toEqual(["createPaymentLink: ok", "createPaymentLink: interrupted"]));
    expect(called).toHaveLength(1);
  });

  it("reads a document in a side Conversation on the provider's channel, apart from the open Conversation", { timeout: 60_000 }, async () => {
    let handshakes = 0;
    renderApp((input, init) => {
      if (String(input).endsWith("/v1/handshake")) {
        handshakes += 1;
      }
      return fetch(input, init);
    });
    await eventually(() => expect(controls).toBeDefined());
    let mainID = "";
    act(() => {
      mainID = controls?.startSession() ?? "";
    });
    send("Hello");
    await eventually(() => expect(texts()).toContain("Answer to Hello"));
    const side = await act(async () => {
      const opened = await controls?.startSideConversation();
      if (!opened) {
        throw new Error("no side Conversation");
      }
      return opened;
    });
    const invoice = await side.prepareDocument(new Blob(["Invoice 2026-118: 4 hours of design at 90 EUR"], { type: "text/plain" }), "invoice.txt");
    expect(await side.sendMessage("Read the invoice", { documents: [invoice] })).toMatchObject({ status: "completed", text: expect.stringContaining("Invoice 2026-118") });
    send("Next");
    await eventually(() => expect(texts()).toContain("Answer to Next"));
    const prompts = modelRequests(stack.fake).map((request) => request.body);
    expect(prompts.filter((prompt) => prompt.includes("Invoice 2026-118"))).toHaveLength(1);
    expect(prompts.at(-1)).not.toContain("Read the invoice");
    expect(texts().some((text) => text?.includes("invoice"))).toBe(false);
    expect(controls?.getID()).toBe(mainID);
    expect(side.conversationID).not.toBe(mainID);
    await side.delete();
    const listed = await act(async () => (await controls?.listConversations())?.conversations.map((conversation) => conversation.conversationID));
    expect(listed).toEqual([mainID]);
    await (await act(async () => controls?.startSideConversation()))?.delete();
    expect(handshakes).toBe(1);
  });
});
