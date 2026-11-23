import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { entry, json, record, sse, started, storedCall } from "../../sdk/tests/helpers/scripted.js";
import { createConversationController } from "../src/conversationController.js";
import { useConversation } from "../src/useConversation.js";
import { fakeService, frames, gate, heldStream, providerFor } from "./helpers.js";
import type { FakeService } from "./helpers.js";

const completed = (text: string) => [{ kind: "text.delta", text }, { kind: "turn.completed" }];
const existingID = "00000000-0000-4000-8000-00000000000f";
const missing = () => Response.json({ error: "conversationNotFound" }, { status: 404 });

function attachTo(controller: ReturnType<typeof createConversationController>, service: FakeService) {
  return controller.attach({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", fetch: service.fetch, verification: "off", getSessionToken: async () => ({ token: "wst_test", expiresIn: 900 }) });
}

describe("work that settles after it stopped being current", () => {
  it("reports nothing when a poll of a Turn running elsewhere fails after its client was replaced", async () => {
    const first = fakeService();
    const running = "00000000-0000-4000-8000-0000000000f4";
    const failing = gate();
    first.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Elsewhere", messageID: running })], running)));
    first.reads.push(async () => {
      await failing.opened;
      return missing();
    });
    const second = fakeService();
    second.reads.push(() => new Promise(() => undefined));
    const onError = vi.fn();
    const controller = createConversationController();
    controller.setCallbacks({ onError });
    attachTo(controller, first);
    controller.controls.startSession({ conversationID: existingID });
    await vi.waitFor(() => expect(first.requests.filter((request) => request.method === "GET" && !request.path.endsWith("/capabilities"))).toHaveLength(2), { timeout: 5_000 });
    attachTo(controller, second);
    failing.open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onError).not.toHaveBeenCalled();
  }, 10_000);

  it("never recreates a Conversation whose creating Turn was out when its session ended, once its id is opened again", async () => {
    const service = fakeService();
    service.turns.push(() => heldStream(frames([started("t1"), ...completed("Lost")]), new Promise(() => undefined), 0));
    service.reads.push(missing);
    service.turns.push(() => sse([started("t2"), ...completed("Again")]));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let conversationID = "";
    act(() => {
      conversationID = result.current.startSession();
    });
    act(() => {
      void result.current.sendUserMessage("Hi").catch(() => undefined);
    });
    await waitFor(() => expect(service.messageIDs).toHaveLength(1));
    act(() => {
      result.current.endSession();
      result.current.startSession({ conversationID });
    });
    await act(async () => {
      await result.current.sendUserMessage("Again");
    });
    const bodies = service.requests.filter((request) => request.method === "POST").map((request) => JSON.parse(request.body) as { createsConversation?: boolean });
    expect(bodies.map((body) => body.createsConversation)).toEqual([true, undefined]);
  });

  it("keeps a reconciliation read that fails after a newer send succeeded from setting the session's error", async () => {
    const service = fakeService();
    const failing = gate();
    service.turns.push(() => sse([started("t1"), ...completed("First")]));
    service.reads.push(async () => {
      await failing.opened;
      return missing();
    });
    service.turns.push(() => sse([started("t2"), ...completed("Second")]));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.sendUserMessage("First");
    });
    await waitFor(() => expect(service.requests.filter((request) => request.method === "GET" && !request.path.endsWith("/capabilities"))).toHaveLength(1));
    await act(async () => {
      await result.current.sendUserMessage("Second");
    });
    failing.open();
    await act(async () => {
      await first;
    });
    expect([result.current.status, result.current.message]).toEqual(["connected", undefined]);
  });

  it("shows nothing of an answer in the session its onMessage callback started", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("Answer")]));
    let restart: () => void = () => undefined;
    const onMessage = vi.fn((payload: { role: string }) => {
      if (payload.role === "agent") {
        restart();
      }
    });
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onMessage }) });
    restart = () => {
      result.current.startSession();
    };
    let first = "";
    act(() => {
      first = result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    expect([result.current.getID() === first, result.current.messages]).toEqual([false, []]);
  });

  it("reports no answer once the status change its success published started a new session", async () => {
    const service = fakeService();
    service.turns.push(() => Response.json({ error: "invalidRequest" }, { status: 400 }));
    service.reads.push(() => json(record([])));
    service.turns.push(() => sse([started("t1"), ...completed("Answer")]));
    let restart: () => void = () => undefined;
    const onStatusChange = vi.fn(({ status }: { status: string }) => {
      if (status === "connected") {
        restart();
      }
    });
    const onMessage = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onStatusChange, onMessage }) });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Bad");
    });
    expect(result.current.status).toBe("error");
    restart = () => {
      restart = () => undefined;
      result.current.startSession();
    };
    await act(async () => {
      await result.current.sendUserMessage("Good");
    });
    expect(onMessage.mock.calls.map(([payload]) => (payload as { role: string }).role)).toEqual(["user", "user"]);
  });

  it("keeps an interrupted answer's partial text while history holds only the message that started it", async () => {
    const service = fakeService();
    const onlyMessage = () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: service.messageIDs[0] })]));
    service.turns.push(() => sse([started("t1"), { kind: "text.delta", text: "Par" }]));
    service.reads.push(onlyMessage, onlyMessage);
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      expect(await result.current.sendUserMessage("Hi")).toMatchObject({ status: "failed", partialText: "Par" });
    });
    expect(result.current.messages.map((message) => [message.key, message.text])).toEqual([
      ["local:1", "Hi"],
      ["local:1:answer", "Par"],
    ]);
  });

  it("opens nothing for a session its own status change ended", async () => {
    const service = fakeService();
    let end: () => void = () => undefined;
    const onStatusChange = vi.fn(({ status }: { status: string }) => {
      if (status === "connecting") {
        end();
      }
    });
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onStatusChange }) });
    await waitFor(() => expect(result.current.capabilities).toBeDefined());
    end = () => {
      result.current.endSession();
    };
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect([result.current.getID(), service.requests.filter((request) => !request.path.endsWith("/capabilities"))]).toEqual(["", []]);
  });

  it("keeps reading history while it still runs the Turn that just ended, then shows what it stored", async () => {
    const service = fakeService();
    const first = () => service.messageIDs[0];
    service.turns.push(() => sse([started("t1"), ...completed("Live")]));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: first() })], first())));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: first() }), entry(2, "t1", { kind: "assistantMessage", text: "From history", messageID: first() })])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    await waitFor(() => expect(result.current.messages.map((message) => message.text)).toEqual(["Hi", "From history"]), { timeout: 5_000 });
  }, 10_000);

  it("settles a send and stops replying when its Turn ends, while the history read after it is still out", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("Done")]));
    service.reads.push(() => new Promise(() => undefined));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    let settled: unknown;
    await act(async () => {
      settled = await Promise.race([result.current.sendUserMessage("Hi"), new Promise((resolve) => setTimeout(() => resolve("hung"), 500))]);
    });
    expect([settled, result.current.isReplying]).toEqual([{ status: "completed", text: "Done" }, false]);
  });

  it("claims no creation for a started session its own status change ended, so its id opens without recreating it", async () => {
    const service = fakeService();
    service.reads.push(missing);
    service.turns.push(missing);
    service.reads.push(missing);
    let end: () => void = () => undefined;
    const onStatusChange = vi.fn(({ status }: { status: string }) => {
      if (status === "connected") {
        end();
      }
    });
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onStatusChange }) });
    await waitFor(() => expect(result.current.capabilities).toBeDefined());
    end = () => {
      end = () => undefined;
      result.current.endSession();
    };
    let conversationID = "";
    act(() => {
      conversationID = result.current.startSession();
    });
    act(() => {
      result.current.startSession({ conversationID });
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    expect(service.requests.filter((request) => request.method === "POST").map((request) => JSON.parse(request.body) as Record<string, unknown>)).toEqual([{ messageID: expect.any(String), message: { text: "Hi" } }]);
  });

  it("leaves pending, without any closure Turn, a round a Turn followed elsewhere ended on", async () => {
    const service = fakeService();
    const running = "00000000-0000-4000-8000-0000000000f5";
    const asked = [entry(1, "t1", { kind: "endUserMessage", text: "Pay", messageID: running }), entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true, messageID: running })];
    service.reads.push(() => json(record([asked[0]], running)));
    service.reads.push(() => json(record(asked)));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(result.current.messages.map((message) => message.role)).toEqual(["user", "tools"]), { timeout: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([result.current.messages[1], service.requests.filter((request) => request.method === "POST")]).toEqual([expect.objectContaining({ outstanding: true }), []]);
  }, 10_000);
});
