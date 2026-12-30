import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { json, record, sse, started } from "../../sdk/tests/helpers/scripted.js";
import { ConversationProvider } from "../src/conversationProvider.js";
import { useConversation } from "../src/useConversation.js";
import { fakeService, frames, gate, heldStream, providerFor } from "./helpers.js";

const completed = (text: string) => [{ kind: "text.delta", text }, { kind: "turn.completed" }];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("what each operation may change", () => {
  it("keeps a reopened session's history error when an unrelated listing succeeds", async () => {
    const service = fakeService();
    service.reads.push(() => Response.json({ error: "conversationNotFound" }, { status: 404 }));
    service.others.push(() => Response.json({ conversations: [] }));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: "00000000-0000-4000-8000-00000000000a" });
    });
    await waitFor(() => expect(result.current.status).toBe("error"));
    await act(async () => {
      await result.current.listConversations();
    });
    expect([result.current.status, result.current.message]).toEqual(["error", "conversationNotFound"]);
  });

  it("ignores a send of a replaced client: no reply, answer, reconciliation or end of the replying state for the new one", async () => {
    const first = fakeService();
    const second = fakeService();
    const held = gate();
    first.turns.push(() => heldStream(frames([started("t1"), ...completed("Late")]), held.opened));
    first.reads.push(() => json(record([])));
    const onMessage = vi.fn();
    let fetcher = first.fetch;
    function Wrapper({ children }: { children: React.ReactNode }) {
      return (
        <ConversationProvider serviceURL="http://127.0.0.1:8787" assistantID="a" getSessionToken={async () => ({ token: "wst_test", expiresIn: 900 })} fetch={fetcher} verification="off" onMessage={onMessage}>
          {children}
        </ConversationProvider>
      );
    }
    const { result, rerender } = renderHook(() => useConversation(), { wrapper: Wrapper });
    act(() => {
      result.current.startSession();
    });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Hi").catch(() => undefined);
    });
    await waitFor(() => expect(first.messageIDs).toHaveLength(1));
    fetcher = second.fetch;
    rerender();
    held.open();
    await act(async () => {
      await sent;
    });
    expect([result.current.isReplying, result.current.reply, result.current.messages.map((message) => message.role)]).toEqual([false, "", ["user"]]);
    expect(onMessage.mock.calls).toEqual([[{ message: "Hi", role: "user" }]]);
    expect(first.requests.filter((request) => request.method === "GET" && !request.path.endsWith("/capabilities"))).toEqual([]);
  });

  it("finishes a send whose callbacks throw, reporting each failure on its own", async () => {
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("Fine")]));
    service.reads.push(() => json(record([])));
    service.others.push(() => Response.json({ error: "conversationNotFound" }, { status: 404 }));
    const fail = () => {
      throw new Error("consumer failed");
    };
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onMessage: fail, onStatusChange: fail, onError: fail }) });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      expect(await result.current.sendUserMessage("Hi")).toEqual({ status: "completed", text: "Fine" });
    });
    expect([result.current.isReplying, result.current.messages.map((message) => message.text)]).toEqual([false, ["Hi", "Fine"]]);
    await act(async () => {
      await expect(result.current.listConversations()).rejects.toMatchObject({ code: "conversationNotFound" });
    });
    expect([result.current.status, reportError.mock.calls.length >= 4]).toEqual(["error", true]);
  });

  it("reports the End User's message once its first Turn goes out, once across a token renewal, and never for a message the SDK refused", async () => {
    const service = fakeService();
    service.turns.push(() => Response.json({ error: "tokenExpired" }, { status: 401 }));
    service.turns.push(() => sse([started("t1"), ...completed("Renewed")]));
    service.reads.push(() => json(record([])));
    const onMessage = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onMessage }) });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await expect(result.current.sendUserMessage("a".repeat(20_000))).rejects.toThrow();
    });
    expect([onMessage.mock.calls, result.current.messages]).toEqual([[], []]);
    await act(async () => {
      expect(await result.current.sendUserMessage("Hi")).toEqual({ status: "completed", text: "Renewed" });
    });
    expect(service.messageIDs).toHaveLength(2);
    expect(onMessage.mock.calls).toEqual([[{ message: "Hi", role: "user" }], [{ message: "Renewed", role: "agent", turnID: "t1" }]]);
  });
});

describe("sends that overlap", () => {
  it("keeps a running send replying when a later send is refused before it goes out, and shows a failure without streamed text", async () => {
    const service = fakeService();
    const held = gate();
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "turn.failed", failure: { reason: "modelFailed", detail: "outputTokenLimit" } }]), held.opened));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    let running: Promise<unknown> = Promise.resolve();
    act(() => {
      running = result.current.sendUserMessage("Hi");
    });
    await waitFor(() => expect(service.messageIDs).toHaveLength(1));
    await act(async () => {
      await expect(result.current.sendUserMessage("a".repeat(20_000))).rejects.toThrow();
    });
    expect([result.current.isReplying, result.current.messages.map((message) => message.text)]).toEqual([true, ["Hi"]]);
    service.reads.length = 0;
    service.reads.push(() => json(record([])));
    held.open();
    await act(async () => {
      expect(await running).toMatchObject({ status: "failed", reason: "modelFailed", endedBy: "service" });
    });
    expect([result.current.isReplying, result.current.messages.map((message) => [message.role, message.text, "failure" in message && message.failure, "failureDetail" in message && message.failureDetail])]).toEqual([
      false,
      [
        ["user", "Hi", false, false],
        ["assistant", "", "modelFailed", "outputTokenLimit"],
      ],
    ]);
  });

  it("keeps an operation's error when a send that started before it completes", async () => {
    const service = fakeService();
    const held = gate();
    service.turns.push(() => heldStream(frames([started("t1"), ...completed("Late")]), held.opened));
    service.reads.push(() => json(record([])));
    service.others.push(() => Response.json({ error: "conversationNotFound" }, { status: 404 }));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Hi");
    });
    await waitFor(() => expect(service.messageIDs).toHaveLength(1));
    await act(async () => {
      await expect(result.current.deleteConversation("00000000-0000-4000-8000-00000000000b")).rejects.toMatchObject({ code: "conversationNotFound" });
    });
    held.open();
    await act(async () => {
      await sent;
    });
    expect([result.current.status, result.current.message]).toEqual(["error", "conversationNotFound"]);
  });
});
