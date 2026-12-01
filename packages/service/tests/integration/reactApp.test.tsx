import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ConversationControls } from "@usewisp/embed-react/conversationTypes";
import type { ToolHandler } from "@usewisp/embed-sdk/toolRound";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installFakeMicrophone } from "../../../sdk/tests/helpers/fakeMicrophone.js";
import type { FakeMicrophone } from "../../../sdk/tests/helpers/fakeMicrophone.js";
import { call, testDocument } from "../helpers/api.js";
import { ReactApp } from "../helpers/reactApp.js";
import { startStack, tokenSource } from "../helpers/stack.js";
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

function renderApp() {
  return render(
    <ReactApp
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
});
