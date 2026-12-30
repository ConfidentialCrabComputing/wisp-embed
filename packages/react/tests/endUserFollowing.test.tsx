import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { createMemoryKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import { SessionTokenSourceError } from "@usewisp/embed-sdk/client";
import { entry, json, record, sse, started } from "../../sdk/tests/helpers/scripted.js";
import { ConversationProvider } from "../src/conversationProvider.js";
import type { ConversationCallbacks } from "../src/conversationTypes.js";
import { useConversation } from "../src/useConversation.js";
import { fakeService, gate } from "./helpers.js";
import type { FakeService } from "./helpers.js";
import { completed, existingID } from "./sessionHelpers.js";

type TokenSource = () => Promise<SessionToken>;

function providerWith(service: FakeService, getSessionToken: TokenSource, options: ConversationCallbacks & { endUserKey?: () => string; browserKey?: true } = {}) {
  const { endUserKey, browserKey, ...callbacks } = options;
  const browserKeyStore = createMemoryKeyStore();
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ConversationProvider serviceURL="http://127.0.0.1:8787" assistantID="a" endUserKey={endUserKey?.()} getSessionToken={getSessionToken} browserKey={browserKey} browserKeyStore={browserKeyStore} fetch={service.fetch} verification="off" {...callbacks}>
        {children}
      </ConversationProvider>
    );
  };
}

function tokensThen(first: SessionToken[], thrown: SessionTokenSourceError) {
  const queue = [...first];
  return vi.fn(async () => {
    const next = queue.shift();
    if (!next) {
      throw thrown;
    }
    return next;
  });
}

async function chatted(result: { current: ReturnType<typeof useConversation> }) {
  act(() => {
    result.current.startSession();
  });
  await act(async () => {
    expect(await result.current.sendUserMessage("Hi")).toEqual({ status: "completed", text: "Hello" });
  });
  expect(result.current.messages.map((message) => message.text)).toEqual(["Hi", "Hello"]);
}

describe("a token source that says the End User changed or signed out", () => {
  it("shows the error status with the kind as its message, and calls onError once with the error", async () => {
    const service = fakeService();
    const thrown = new SessionTokenSourceError("signedOut");
    const getSessionToken = tokensThen([], thrown);
    const onError = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerWith(service, getSessionToken, { onError }) });
    await waitFor(() => expect([result.current.status, result.current.message]).toEqual(["error", "signedOut"]));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onError.mock.calls).toEqual([["signedOut", thrown]]);
    expect(service.requests).toEqual([]);
  });

  it("closes the open Conversation and clears its messages when a renewal of the token throws, with no request in flight", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("Hello")]));
    service.reads.push(() => json(record([])));
    const thrown = new SessionTokenSourceError("endUserChanged");
    const getSessionToken = tokensThen([{ token: "wst_first", expiresIn: 121 }], thrown);
    const onError = vi.fn();
    const onStatusChange = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerWith(service, getSessionToken, { onError, onStatusChange }) });
    await chatted(result);
    onStatusChange.mockClear();
    await waitFor(() => expect(getSessionToken).toHaveBeenCalledTimes(2), { timeout: 3000 });
    await waitFor(() => expect([result.current.status, result.current.message, result.current.messages, result.current.getID()]).toEqual(["error", "endUserChanged", [], ""]));
    expect([result.current.isReplying, result.current.reply]).toEqual([false, ""]);
    expect(onError.mock.calls).toEqual([["endUserChanged", thrown]]);
    expect(onStatusChange.mock.calls).toEqual([[{ status: "error" }]]);
  });

  it("ends a send whose token throws as aborted, adds no failed answer after the clear, and reports the error once", async () => {
    const service = fakeService();
    service.turns.push(() => Response.json({ error: "tokenExpired" }, { status: 401 }));
    const thrown = new SessionTokenSourceError("signedOut");
    const getSessionToken = tokensThen([{ token: "wst_first", expiresIn: 900 }], thrown);
    const onError = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerWith(service, getSessionToken, { onError }) });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      expect(await result.current.sendUserMessage("Hi")).toMatchObject({ status: "failed", reason: "aborted", endedBy: "client" });
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([result.current.status, result.current.message, result.current.messages, result.current.getID()]).toEqual(["error", "signedOut", [], ""]);
    expect(onError.mock.calls).toEqual([["signedOut", thrown]]);
  });

  it("reports a later throw of the token source again", async () => {
    const service = fakeService();
    const getSessionToken = vi.fn(() => Promise.reject(new SessionTokenSourceError("signedOut")));
    const onError = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerWith(service, getSessionToken, { onError }) });
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    await act(async () => {
      await expect(result.current.listConversations()).rejects.toMatchObject({ reason: "unauthenticated" });
    });
    expect(onError.mock.calls.map(([message]: unknown[]) => message)).toEqual(["signedOut", "signedOut"]);
    expect(result.current.message).toBe("signedOut");
  });

  it("clears the error status once an operation succeeds", async () => {
    const service = fakeService();
    service.others.push(() => Response.json({ conversations: [] }));
    const getSessionToken = vi.fn<TokenSource>();
    getSessionToken.mockRejectedValueOnce(new SessionTokenSourceError("signedOut"));
    getSessionToken.mockResolvedValue({ token: "wst_test", expiresIn: 900 });
    const { result } = renderHook(() => useConversation(), { wrapper: providerWith(service, getSessionToken) });
    await waitFor(() => expect(result.current.message).toBe("signedOut"));
    await act(async () => {
      expect(await result.current.listConversations()).toEqual({ conversations: [] });
    });
    expect([result.current.status, result.current.message]).toEqual(["disconnected", undefined]);
  });

  it("keeps the error status when an operation sent before the throw succeeds after it", async () => {
    const service = fakeService();
    const held = gate();
    service.others.push(async () => {
      await held.opened;
      return Response.json({ conversations: [] });
    });
    const thrown = new SessionTokenSourceError("endUserChanged");
    const getSessionToken = tokensThen([{ token: "wst_first", expiresIn: 121 }], thrown);
    const { result } = renderHook(() => useConversation(), { wrapper: providerWith(service, getSessionToken) });
    await waitFor(() => expect(result.current.capabilities).toBeDefined());
    let listed: Promise<unknown> = Promise.resolve();
    act(() => {
      listed = result.current.listConversations();
    });
    await waitFor(() => expect(result.current.message).toBe("endUserChanged"), { timeout: 3000 });
    held.open();
    await act(async () => {
      await listed;
    });
    expect([result.current.status, result.current.message]).toEqual(["error", "endUserChanged"]);
  });

  it("recognizes the error of another copy of the SDK", async () => {
    const service = fakeService();
    const otherCopy = Object.assign(new Error("signed out"), { name: "SessionTokenSourceError", kind: "signedOut" });
    const onError = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerWith(service, () => Promise.reject(otherCopy), { onError }) });
    await waitFor(() => expect(result.current.message).toBe("signedOut"));
    expect(onError.mock.calls).toEqual([["signedOut", otherCopy]]);
  });

  it("clears the error status once the token source returns a token again, for a history read too", async () => {
    const service = fakeService();
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" }), entry(2, "t1", { kind: "assistantMessage", text: "Hello" })])));
    const getSessionToken = vi.fn<TokenSource>();
    getSessionToken.mockRejectedValueOnce(new SessionTokenSourceError("signedOut"));
    const { result } = renderHook(() => useConversation(), { wrapper: providerWith(service, getSessionToken) });
    await waitFor(() => expect(result.current.message).toBe("signedOut"));
    getSessionToken.mockResolvedValue({ token: "wst_test", expiresIn: 900 });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(result.current.messages.map((message) => message.text)).toEqual(["Hi", "Hello"]));
    expect([result.current.status, result.current.message]).toEqual(["connected", undefined]);
  });

  it("keeps the usual unauthenticated failure for any other error of the token source", async () => {
    const service = fakeService();
    const thrown = new Error("HTTP 500");
    const onError = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerWith(service, () => Promise.reject(thrown), { onError }) });
    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(onError.mock.calls[0]?.[0]).toBe("unauthenticated");
    expect(result.current.message).toBe("unauthenticated");
  });
});

describe("the endUserKey prop", () => {
  it.each([[undefined], [true as const]])("keeps the client and the open Conversation for the same key, and starts again with an empty view for another key, with browserKey %s", async (browserKey) => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("Hello")]));
    service.reads.push(() => json(record([])));
    let endUserKey = "u1";
    const getSessionToken = vi.fn(async () => ({ token: "wst_test", expiresIn: 900 }));
    const { result, rerender } = renderHook(() => useConversation(), { wrapper: providerWith(service, getSessionToken, { endUserKey: () => endUserKey, browserKey }) });
    await chatted(result);
    const conversationID = result.current.getID();
    rerender();
    expect([result.current.getID(), result.current.messages.length]).toEqual([conversationID, 2]);
    endUserKey = "u2";
    rerender();
    expect([result.current.getID(), result.current.messages, result.current.status]).toEqual(["", [], "disconnected"]);
  });
});
