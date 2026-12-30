import { act, renderHook, waitFor } from "@testing-library/react";
import { RequestFailed } from "@usewisp/embed-sdk/transport";
import { describe, expect, it, vi } from "vitest";
import { json, record, sse, started, toolCall } from "../../sdk/tests/helpers/scripted.js";
import { createConversationController } from "../src/conversationController.js";
import { useConversation } from "../src/useConversation.js";
import { useConversationClientTool } from "../src/useConversationClientTool.js";
import { fakeService, frames, gate, heldStream, providerFor } from "./helpers.js";
import type { FakeService } from "./helpers.js";
import { switchable } from "./sessionHelpers.js";

const clientOptions = { serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken: async () => ({ token: "wst_test", expiresIn: 900 }), verification: "off" as const };
const completed = (text: string) => [{ kind: "text.delta", text }, { kind: "turn.completed" }];

function countHandshakes(service: FakeService): () => number {
  const sealed = service.fetch;
  let handshakes = 0;
  service.fetch = (input, init) => {
    if (String(input).endsWith("/v1/handshake")) {
      handshakes += 1;
    }
    return sealed(input, init);
  };
  return () => handshakes;
}

const turnPaths = (service: FakeService) => service.requests.filter((request) => request.method === "POST" && request.path.endsWith("/turns")).map((request) => request.path);

describe("a side Conversation", () => {
  it("runs on the provider's channel and leaves the open Conversation, its messages and its callbacks as they were", async () => {
    const service = fakeService();
    const handshakes = countHandshakes(service);
    service.turns.push(() => sse([started("t1"), ...completed("Main answer")]));
    service.turns.push(() => sse([started("t2"), ...completed("Side answer")]));
    const onMessage = vi.fn();
    const onStatusChange = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onMessage, onStatusChange }) });
    let mainID = "";
    act(() => {
      mainID = result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    const shown = result.current.messages;
    const calls = onMessage.mock.calls.length;
    const statuses = onStatusChange.mock.calls.length;
    const side = await act(() => result.current.startSideConversation({ contextualUpdates: ["The End User opened the invoice form."] }));
    expect(side.conversationID).not.toBe(mainID);
    const outcome = await act(() => side.sendMessage("Read this"));
    expect(outcome).toEqual({ status: "completed", text: "Side answer" });
    expect([result.current.getID(), result.current.conversationID, result.current.messages, result.current.reply, result.current.isReplying, result.current.status]).toEqual([mainID, mainID, shown, "", false, "connected"]);
    expect([onMessage.mock.calls.length, onStatusChange.mock.calls.length]).toEqual([calls, statuses]);
    expect(turnPaths(service)).toEqual([expect.stringContaining(mainID), expect.stringContaining(side.conversationID)]);
    expect(JSON.parse(service.requests.filter((request) => request.path.endsWith("/turns"))[1]?.body ?? "{}")).toMatchObject({ message: { text: "Read this" }, createsConversation: true, contextualUpdates: ["The End User opened the invoice form."] });
    expect(handshakes()).toBe(1);
  });

  it("starts when no Conversation is open and opens none", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("Side answer")]));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    const side = await act(() => result.current.startSideConversation());
    expect(await act(() => side.sendMessage("Read this"))).toEqual({ status: "completed", text: "Side answer" });
    expect([result.current.getID(), result.current.conversationID, result.current.messages]).toEqual(["", undefined, []]);
  });

  it("waits for the provider's client when it is not attached yet", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("Side answer")]));
    const controller = createConversationController();
    let settled = false;
    const pending = controller.controls.startSideConversation().then((side) => {
      settled = true;
      return side;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    const detach = controller.attach({ ...clientOptions, fetch: service.fetch });
    const side = await pending;
    expect(await side.sendMessage("Read this")).toEqual({ status: "completed", text: "Side answer" });
    detach();
  });

  it("rejects with aborted when the provider's client closes while the start is settling", async () => {
    const service = fakeService();
    const controller = createConversationController();
    const detach = controller.attach({ ...clientOptions, fetch: service.fetch });
    const starting = controller.controls.startSideConversation();
    await Promise.resolve();
    detach();
    await expect(starting).rejects.toEqual(new RequestFailed("aborted"));
  });

  it("starts on the next client when the provider replaces its client while the start is settling", async () => {
    const first = fakeService();
    const second = fakeService();
    second.turns.push(() => sse([started("t1"), ...completed("On the next client")]));
    const controller = createConversationController();
    const detach = controller.attach({ ...clientOptions, fetch: first.fetch });
    const starting = controller.controls.startSideConversation();
    await Promise.resolve();
    detach();
    controller.attach({ ...clientOptions, fetch: second.fetch });
    expect(await (await starting).sendMessage("Read this")).toEqual({ status: "completed", text: "On the next client" });
    expect(turnPaths(first)).toEqual([]);
  });

  it("rejects with aborted once the provider has unmounted, and its started Conversation ends with the provider's client", async () => {
    const service = fakeService();
    const { result, unmount } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    const controls = result.current;
    const side = await act(() => controls.startSideConversation());
    unmount();
    await expect(controls.startSideConversation()).rejects.toEqual(new RequestFailed("aborted"));
    expect(await side.sendMessage("Read this")).toMatchObject({ status: "failed", reason: "aborted", endedBy: "client" });
    expect(turnPaths(service)).toEqual([]);
  });

  it("runs the provider's Client Tools", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), toolCall, { kind: "turn.toolResultsRequired" }]));
    service.turns.push(() => sse([started("t2"), ...completed("Balance read")]));
    const handler = vi.fn((_args: unknown) => ({ balance: 2 }));
    const { result } = renderHook(
      () => {
        useConversationClientTool("getBalance", handler);
        return useConversation();
      },
      { wrapper: providerFor(service) },
    );
    const side = await act(() => result.current.startSideConversation());
    expect(await act(() => side.sendMessage("Balance?"))).toEqual({ status: "completed", text: "Balance read" });
    expect(handler.mock.calls[0]?.[0]).toEqual({ currency: "EUR" });
    expect(result.current.messages).toEqual([]);
  });

  it("runs at the same time as a Turn of the open Conversation, and neither cancels the other", async () => {
    const service = fakeService();
    const held = gate();
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Main " }, { kind: "text.delta", text: "answer" }, { kind: "turn.completed" }]), held.opened, 2));
    service.turns.push(() => sse([started("t2"), ...completed("Side answer")]));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    let main: Promise<unknown> = Promise.resolve();
    act(() => {
      main = result.current.sendUserMessage("Hi");
    });
    await waitFor(() => expect(result.current.reply).toBe("Main "));
    const side = await act(() => result.current.startSideConversation());
    expect(await act(() => side.sendMessage("Read this"))).toEqual({ status: "completed", text: "Side answer" });
    expect([result.current.isReplying, result.current.reply]).toEqual([true, "Main "]);
    held.open();
    await act(async () => {
      expect(await main).toEqual({ status: "completed", text: "Main answer" });
    });
  });

  it("deletes itself without ending the open Conversation, and its refused deletion sets no error status and calls no onError", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("Side answer")]));
    service.others.push(() => new Response(null, { status: 204 }));
    service.others.push(() => Response.json({ error: "turnInProgress" }, { status: 409 }));
    const onError = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onError }) });
    let mainID = "";
    act(() => {
      mainID = result.current.startSession();
    });
    const side = await act(() => result.current.startSideConversation());
    await act(() => side.sendMessage("Read this"));
    await act(() => side.delete());
    expect(service.requests.at(-1)).toMatchObject({ method: "DELETE", path: expect.stringContaining(side.conversationID) });
    const failing = await act(() => result.current.startSideConversation());
    await act(async () => {
      await expect(failing.delete()).rejects.toMatchObject({ httpStatus: 409, code: "turnInProgress" });
    });
    expect([result.current.getID(), result.current.status, onError.mock.calls]).toEqual([mainID, "connected", []]);
  });

  it("shows its limit in the provider's status, which follows the shared connection, without calling onError or changing the messages", async () => {
    const service = fakeService();
    service.turns.push(() => sse([{ kind: "turn.limit", scope: "endUserDay", retryAt: "2026-11-24T00:00:00.000Z" }]));
    const onError = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onError }) });
    act(() => {
      result.current.startSession();
    });
    const side = await act(() => result.current.startSideConversation());
    expect(await act(() => side.sendMessage("Read this"))).toMatchObject({ status: "limit", scope: "endUserDay" });
    expect([result.current.status, result.current.retryAt, result.current.messages, onError.mock.calls]).toEqual(["limit", "2026-11-24T00:00:00.000Z", [], []]);
  });

  it("stops with the client the provider replaces, and a new one starts on the next client", async () => {
    const first = fakeService();
    const second = fakeService();
    second.turns.push(() => sse([started("t1"), ...completed("On the next client")]));
    const { result, replace } = switchable(first);
    const before = await act(() => result.current.startSideConversation());
    replace(second);
    expect(await before.sendMessage("Read this")).toMatchObject({ status: "failed", reason: "aborted", endedBy: "client" });
    await expect(before.prepareDocument(new Blob(["notes"], { type: "text/plain" }), "notes.txt")).rejects.toEqual(new RequestFailed("aborted"));
    const after = await act(() => result.current.startSideConversation());
    expect(await act(() => after.sendMessage("Read this"))).toEqual({ status: "completed", text: "On the next client" });
    expect([turnPaths(first), turnPaths(second)]).toEqual([[], [expect.stringContaining(after.conversationID)]]);
  });
});
