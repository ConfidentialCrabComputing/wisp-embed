import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { entry, json, record, sse, started, storedCall, toolCall } from "../../sdk/tests/helpers/scripted.js";
import { createConversationController } from "../src/conversationController.js";
import { useConversation } from "../src/useConversation.js";
import { fakeService, frames, gate, heldStream, providerFor } from "./helpers.js";
import type { FakeService } from "./helpers.js";

const completed = (text: string) => [{ kind: "text.delta", text }, { kind: "turn.completed" }];
const existingID = "00000000-0000-4000-8000-00000000000e";
const failing = () => Response.json({ error: "internalError" }, { status: 503 });
const deletions = (service: FakeService) => service.requests.filter((request) => request.method === "DELETE");

function attachTo(controller: ReturnType<typeof createConversationController>, service: FakeService) {
  return controller.attach({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", fetch: service.fetch, verification: "off", getSessionToken: async () => ({ token: "wst_test", expiresIn: 900 }) });
}

describe("recovering a session", () => {
  it("gives onError what getSessionToken rejected with, as the cause in its context", async () => {
    const service = fakeService();
    const backendDown = new Error("token route answered 503");
    const errors: unknown[] = [];
    const controller = createConversationController();
    controller.attach({
      serviceURL: "http://127.0.0.1:8787",
      assistantID: "a",
      fetch: service.fetch,
      verification: "off",
      getSessionToken: async () => {
        throw backendDown;
      },
    });
    controller.setCallbacks({ onError: (_message, context) => errors.push(context) });
    controller.controls.startSession();
    await controller.controls.sendUserMessage("Hi").catch(() => undefined);
    await waitFor(() => expect(errors).toContainEqual(expect.objectContaining({ reason: "unauthenticated", cause: backendDown })));
  });

  it("reopens a Conversation through passing failures of its history read and of its stale round's closure", async () => {
    const service = fakeService();
    const stale = () => json(record([entry(1, "t0", { kind: "endUserMessage", text: "Pay" }), entry(2, "t0", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true })]));
    service.reads.push(failing, stale, stale, () => json(record([entry(1, "t0", { kind: "endUserMessage", text: "Pay" }), entry(2, "t0", { kind: "assistantMessage", text: "Closed" })])));
    service.turns.push(failing, () => sse([started("tc"), ...completed("Closed")]));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(result.current.messages.map((message) => message.text)).toEqual(["Pay", "Closed"]), { timeout: 12_000 });
    expect([result.current.status, result.current.message]).toEqual(["connected", undefined]);
  }, 15_000);

  it("keys the answer to a round recovered before its Turn started as the answer to the message that opened it", async () => {
    const service = fakeService();
    const opened = () => service.messageIDs[0];
    service.turns.push(() => sse([]), () => sse([started("t2"), ...completed("Noted")]));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: opened() }), entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true, messageID: opened() })])));
    service.reads.push(() =>
      json(
        record([
          entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: opened() }),
          entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: false, messageID: opened() }),
          entry(3, "t2", { kind: "toolResults", results: [{ callID: "c1", outcome: { status: "interrupted", message: "x" } }], messageID: service.messageIDs[1] }),
          entry(4, "t2", { kind: "assistantMessage", text: "Noted", messageID: service.messageIDs[1] }),
        ]),
      ),
    );
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      expect(await result.current.sendUserMessage("Hi")).toEqual({ status: "completed", text: "Noted" });
    });
    expect(result.current.messages.filter((message) => message.role !== "tools").map((message) => [message.text, message.key])).toEqual([
      ["Hi", "local:1"],
      ["Noted", "local:1:answer"],
    ]);
  });

  it("refuses a deletion whose probe answered after its client was replaced, sending no deletion", async () => {
    const first = fakeService();
    const present = gate();
    first.turns.push(() => sse([{ kind: "turn.limit", scope: "endUserDay", retryAt: "2026-11-24T00:00:00.000Z" }]));
    first.reads.push(() => Response.json({ error: "conversationNotFound" }, { status: 404 }));
    first.reads.push(async () => {
      await present.opened;
      return json(record([]));
    });
    const second = fakeService();
    second.reads.push(() => new Promise(() => undefined));
    const controller = createConversationController();
    attachTo(controller, first);
    const conversationID = controller.controls.startSession();
    await controller.controls.sendUserMessage("Hi");
    const deletion = controller.controls.deleteConversation(conversationID).catch((error: unknown) => error);
    await waitFor(() => expect(first.requests.filter((request) => request.method === "GET" && !request.path.endsWith("/capabilities"))).toHaveLength(2));
    attachTo(controller, second);
    present.open();
    expect(await deletion).toMatchObject({ reason: "aborted" });
    expect([deletions(first), deletions(second)]).toEqual([[], []]);
  });

  it("refuses a deletion whose session ended during its probe, sending no deletion", async () => {
    const service = fakeService();
    service.turns.push(() => heldStream(frames([started("t1"), ...completed("Lost")]), new Promise(() => undefined), 0));
    service.reads.push(() => new Promise(() => undefined));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let conversationID = "";
    act(() => {
      conversationID = result.current.startSession();
    });
    act(() => {
      void result.current.sendUserMessage("Hi").catch(() => undefined);
    });
    await waitFor(() => expect(service.messageIDs).toHaveLength(1));
    let deletion: Promise<unknown> = Promise.resolve();
    act(() => {
      deletion = result.current.deleteConversation(conversationID).catch((error: unknown) => error);
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    act(() => {
      result.current.endSession();
    });
    expect(await deletion).toMatchObject({ reason: "aborted" });
    expect(deletions(service)).toEqual([]);
  });

  it("keys the answer to a round recovered inside a stale round's closure apart from the retried message's answer", async () => {
    const service = fakeService();
    const old = "00000000-0000-4000-8000-0000000000a2";
    const id = (index: number) => service.messageIDs[index];
    const closing = (outstanding: boolean) => [
      entry(1, "t0", { kind: "endUserMessage", text: "Pay", messageID: old }),
      entry(2, "t0", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: false, messageID: old }),
      entry(3, "tc", { kind: "toolResults", results: [{ callID: "c1", outcome: { status: "interrupted", message: "x" } }], messageID: id(1) }),
      entry(4, "tc", { kind: "toolCalls", text: "", calls: [storedCall], outstanding, messageID: id(1) }),
    ];
    service.reads.push(() => json(record([])));
    service.turns.push(() => Response.json({ error: "toolResultsRequired" }, { status: 409 }));
    service.reads.push(() => json(record([entry(1, "t0", { kind: "endUserMessage", text: "Pay", messageID: old }), entry(2, "t0", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true, messageID: old })])));
    service.turns.push(() => sse([]));
    service.reads.push(() => json(record(closing(true))));
    service.turns.push(() => sse([started("td"), ...completed("Closure answer")]));
    service.turns.push(() => sse([started("t1"), ...completed("Real")]));
    service.reads.push(() =>
      json(
        record([
          ...closing(false),
          entry(5, "td", { kind: "toolResults", results: [{ callID: "c1", outcome: { status: "interrupted", message: "x" } }], messageID: id(2) }),
          entry(6, "td", { kind: "assistantMessage", text: "Closure answer", messageID: id(2) }),
          entry(7, "t1", { kind: "endUserMessage", text: "Hi", messageID: id(3) }),
          entry(8, "t1", { kind: "assistantMessage", text: "Real", messageID: id(3) }),
        ]),
      ),
    );
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(result.current.status).toBe("connected"));
    await act(async () => {
      expect(await result.current.sendUserMessage("Hi")).toEqual({ status: "completed", text: "Real" });
    });
    const answers = () => result.current.messages.filter((message) => message.role === "assistant").map((message) => [message.text, message.key]);
    await waitFor(() => expect(answers()).toEqual([
      ["Closure answer", `message:${id(2)}:answer`],
      ["Real", "local:1:answer"],
    ]));
  });

  it("never recreates a Conversation whose session ended before it was created when its id is opened again", async () => {
    const service = fakeService();
    const missing = () => Response.json({ error: "conversationNotFound" }, { status: 404 });
    service.reads.push(missing, missing);
    service.turns.push(missing);
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let conversationID = "";
    act(() => {
      conversationID = result.current.startSession();
    });
    await act(async () => {
      await result.current.sendContextualUpdate("Queued");
    });
    act(() => {
      result.current.endSession();
      result.current.startSession({ conversationID });
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    expect(service.requests.filter((request) => request.method === "POST").map((request) => JSON.parse(request.body) as Record<string, unknown>)).toEqual([{ messageID: expect.any(String), message: { text: "Hi" } }]);
  });

  it("leaves the new message and the streamed reply alone while a stale round's closure streams, through every Turn of that closure", async () => {
    const service = fakeService();
    const old = "00000000-0000-4000-8000-0000000000a3";
    const held = gate();
    service.reads.push(() => json(record([])));
    service.turns.push(() => Response.json({ error: "toolResultsRequired" }, { status: 409 }));
    service.reads.push(() => json(record([entry(1, "t0", { kind: "endUserMessage", text: "Pay", messageID: old }), entry(2, "t0", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true, messageID: old })])));
    service.turns.push(() => sse([started("tc"), toolCall, { kind: "turn.toolResultsRequired" }]));
    service.turns.push(() => heldStream(frames([started("td"), { kind: "text.delta", text: "Closure" }, { kind: "turn.completed" }]), held.opened, 2));
    service.turns.push(() => sse([started("t1"), ...completed("Real")]));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(result.current.status).toBe("connected"));
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Hi");
    });
    await waitFor(() => expect(service.messageIDs).toHaveLength(3));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect([result.current.reply, result.current.messages.find((message) => message.key === "local:1")?.turnID]).toEqual(["", undefined]);
    held.open();
    await act(async () => {
      expect(await sent).toEqual({ status: "completed", text: "Real" });
    });
    expect(service.messageIDs).toHaveLength(4);
  });
});
