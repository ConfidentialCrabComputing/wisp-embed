import { act, renderHook, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { InvalidDocument } from "@usewisp/embed-sdk/messageDocuments";
import { describe, expect, it, vi } from "vitest";
import { imageFixtures } from "../../protocol/tests/fixtures/images.js";
import { channelError } from "../../sdk/tests/helpers/fakeEnclave.js";
import { outer } from "../../sdk/tests/helpers/sealedFetch.js";
import { entry, json, record, sse, started } from "../../sdk/tests/helpers/scripted.js";
import { ConversationProvider } from "../src/conversationProvider.js";
import { useConversation } from "../src/useConversation.js";
import { useConversationControls } from "../src/useConversationControls.js";
import { useConversationStatus } from "../src/useConversationStatus.js";
import { fakeService, frames, gate, heldStream, providerFor } from "./helpers.js";

const existingID = "00000000-0000-4000-8000-00000000000e";
const completed = (text: string) => [{ kind: "text.delta", text }, { kind: "turn.completed" }];

describe("useConversation", () => {
  it("starts a new Conversation without a request, streams the reply, then shows stored history under the same keys", async () => {
    const service = fakeService();
    const held = gate();
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Hel" }, { kind: "text.delta", text: "lo" }, { kind: "turn.completed" }]), held.opened, 2));
    service.reads.push(() =>
      json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: service.messageIDs[0] }), entry(2, "t1", { kind: "assistantMessage", text: "Hello", messageID: service.messageIDs[0] })])),
    );
    const onMessage = vi.fn();
    const onStatusChange = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onMessage, onStatusChange }) });
    let conversationID = "";
    act(() => {
      conversationID = result.current.startSession();
    });
    expect([conversationID, result.current.getID(), result.current.status]).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/), conversationID, "connected"]);
    expect(service.requests.filter((request) => !request.path.endsWith("/capabilities"))).toEqual([]);
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Hi");
    });
    await waitFor(() => expect(result.current.reply).toBe("Hel"));
    expect([result.current.isReplying, result.current.messages.map((message) => [message.key, message.role])]).toEqual([true, [["local:1", "user"]]]);
    held.open();
    await act(async () => {
      expect(await sent).toEqual({ status: "completed", text: "Hello" });
    });
    expect([result.current.isReplying, result.current.reply]).toEqual([false, ""]);
    await waitFor(() => expect(result.current.messages.map((message) => message.messageID)).toContain(service.messageIDs[0]));
    expect(result.current.messages.map((message) => [message.key, message.role, message.text, message.messageID])).toEqual([
      ["local:1", "user", "Hi", service.messageIDs[0]],
      ["local:1:answer", "assistant", "Hello", service.messageIDs[0]],
    ]);
    expect(onMessage.mock.calls).toEqual([[{ message: "Hi", role: "user" }], [{ message: "Hello", role: "agent", turnID: "t1" }]]);
    expect(onStatusChange.mock.calls[0]).toEqual([{ status: "connected" }]);
    expect(JSON.parse(service.requests.find((request) => request.path.endsWith("/turns"))?.body ?? "{}")).toMatchObject({ message: { text: "Hi" }, createsConversation: true });
  });

  it("reopens an existing Conversation: connecting while its history loads, then its stored messages; a send waits for that history", async () => {
    const service = fakeService();
    const loaded = gate();
    service.reads.push(async () => {
      await loaded.opened;
      return json(record([entry(1, "t1", { kind: "endUserMessage", text: "Before" }), entry(2, "t1", { kind: "assistantMessage", text: "Earlier" })]));
    });
    service.turns.push(() => sse([started("t2"), ...completed("Now")]));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(result.current.status).toBe("connecting"));
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("After");
    });
    expect(service.requests.some((request) => request.path.endsWith("/turns"))).toBe(false);
    loaded.open();
    await act(async () => {
      await sent;
    });
    await waitFor(() => expect(service.requests.filter((request) => !request.path.endsWith("/capabilities")).map((request) => request.method)).toEqual(["GET", "POST", "GET"]));
    expect(JSON.parse(service.requests.find((request) => request.method === "POST")?.body ?? "{}")).toMatchObject({ message: { text: "After" } });
    expect(JSON.parse(service.requests.find((request) => request.method === "POST")?.body ?? "{}")).not.toHaveProperty("createsConversation");
  });

  it("never lets a history read of a session already left replace the current one", async () => {
    const service = fakeService();
    const loaded = gate();
    service.reads.push(async () => {
      await loaded.opened;
      return json(record([entry(1, "t1", { kind: "endUserMessage", text: "Old" })]));
    });
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(service.requests.some((request) => request.method === "GET" && request.path.includes(existingID))).toBe(true));
    let fresh = "";
    act(() => {
      fresh = result.current.startSession();
    });
    loaded.open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([result.current.getID(), result.current.messages, result.current.status]).toEqual([fresh, [], "connected"]);
  });

  it("keeps replying until the newest send ends: an earlier send never clears it", async () => {
    const service = fakeService();
    const first = gate();
    service.turns.push(() => heldStream(frames([started("t1"), ...completed("One")]), first.opened));
    service.turns.push(() => sse([started("t2"), ...completed("Two")]));
    service.reads.push(() => json(record([])), () => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    let earlier: Promise<unknown> = Promise.resolve();
    let later: Promise<unknown> = Promise.resolve();
    act(() => {
      earlier = result.current.sendUserMessage("One");
      later = result.current.sendUserMessage("Two");
    });
    await waitFor(() => expect(service.messageIDs).toHaveLength(1));
    first.open();
    await act(async () => {
      await earlier;
    });
    expect(result.current.isReplying).toBe(true);
    await act(async () => {
      await later;
    });
    expect(result.current.isReplying).toBe(false);
  });

  it("queues Contextual Updates before the Conversation is stored and sends them through their route afterwards, reads capabilities once and images by position", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("Seen")]));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Look", images: [{ mediaType: "image/png", byteLength: 4 }], messageID: service.messageIDs[0] }), entry(2, "t1", { kind: "assistantMessage", text: "Seen", messageID: service.messageIDs[0] })])));
    service.others.push(() => new Response(null, { status: 204 }));
    service.others.push(() => new Response(new Uint8Array([1, 2, 3, 4]), { headers: { "content-type": "image/png" } }));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    await waitFor(() => expect(result.current.capabilities?.dictation).toBe(false));
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.sendContextualUpdate("On the invoices page");
    });
    expect(service.requests.filter((request) => request.path.endsWith("/contextual-updates"))).toEqual([]);
    await act(async () => {
      await result.current.sendUserMessage("Look");
    });
    expect(JSON.parse(service.requests.find((request) => request.path.endsWith("/turns"))?.body ?? "{}").contextualUpdates).toEqual(["On the invoices page"]);
    await waitFor(() => expect(result.current.messages[0]).toMatchObject({ role: "user", images: [{ mediaType: "image/png", byteLength: 4, sequence: 1, position: 0 }] }));
    await act(async () => {
      await result.current.sendContextualUpdate("Scrolled down");
    });
    expect((await result.current.readImage(1, 0)).size).toBe(4);
    expect(service.requests.filter((request) => request.path.endsWith("/capabilities"))).toHaveLength(1);
    expect(service.requests.filter((request) => request.path.endsWith("/contextual-updates"))).toHaveLength(1);
  });

  it("shows a limit with its retry time, an unavailable service, an operation's own error, and clears them with the next success", async () => {
    const service = fakeService();
    const onError = vi.fn();
    service.turns.push(() => sse([{ kind: "turn.limit", scope: "endUserDay", retryAt: "2026-11-24T00:00:00.000Z" }]));
    service.turns.push(() => outer(channelError("busy", { "retry-after": "7" })));
    service.others.push(() => Response.json({ error: "conversationNotFound" }, { status: 404 }));
    service.turns.push(() => sse([started("t1"), ...completed("Back")]));
    service.reads.push(() => json(record([])));
    service.reads.push(() => json(record([])));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => ({ conversation: useConversation(), status: useConversationStatus(), controls: useConversationControls() }), { wrapper: providerFor(service, { onError }) });
    act(() => {
      result.current.controls.startSession();
    });
    await act(async () => {
      await expect(result.current.controls.deleteConversation(existingID)).rejects.toMatchObject({ code: "conversationNotFound" });
    });
    expect(result.current.status).toMatchObject({ status: "error", message: "conversationNotFound" });
    await act(async () => {
      expect(await result.current.controls.sendUserMessage("One")).toMatchObject({ status: "limit" });
    });
    expect(result.current.status).toEqual({ status: "limit", retryAt: "2026-11-24T00:00:00.000Z", limitScope: "endUserDay" });
    expect(result.current.conversation).toMatchObject({ status: "limit", limitScope: "endUserDay" });
    await act(async () => {
      expect(await result.current.controls.sendUserMessage("Two")).toMatchObject({ status: "failed", reason: "busy", endedBy: "transport" });
    });
    expect(result.current.status).toMatchObject({ status: "unavailable", retryAt: expect.any(String) });
    expect([result.current.status.limitScope, result.current.conversation.limitScope]).toEqual([undefined, undefined]);
    await act(async () => {
      await result.current.controls.sendUserMessage("Three");
    });
    expect(result.current.status).toEqual({ status: "connected" });
    expect(onError.mock.calls.map(([message]) => message)).toEqual(["conversationNotFound", "limit", "busy"]);
  });

  it("reports an Assistant out of attachment bytes for the day, for a document and for an image, and lets the End User go on with text", async () => {
    const service = fakeService();
    service.documents = true;
    const retryAt = "2026-12-22T00:00:00.000Z";
    service.others.push(() => Response.json({ error: "attachmentBudgetExhausted", retryAt }, { status: 429 }));
    service.turns.push(() => Response.json({ error: "attachmentBudgetExhausted", retryAt }, { status: 429 }));
    service.turns.push(() => sse([started("t1"), ...completed("Text works")]));
    const { result } = renderHook(() => ({ status: useConversationStatus(), controls: useConversationControls() }), { wrapper: providerFor(service) });
    act(() => {
      result.current.controls.startSession();
    });
    await act(async () => {
      await expect(result.current.controls.prepareDocument(new Blob(["Notes"], { type: "text/plain" }), "notes.txt")).rejects.toMatchObject({ httpStatus: 429, code: "attachmentBudgetExhausted", retryAt });
    });
    const png = new Blob([Uint8Array.from(imageFixtures.png)], { type: "image/png" });
    await act(async () => {
      expect(await result.current.controls.sendUserMessage("Look", { images: [png] })).toMatchObject({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 429, code: "attachmentBudgetExhausted", retryAt });
    });
    expect(result.current.status).toMatchObject({ status: "error", message: "attachmentBudgetExhausted" });
    await act(async () => {
      expect(await result.current.controls.sendUserMessage("Only text")).toMatchObject({ status: "completed", text: "Text works" });
    });
    expect(result.current.status).toEqual({ status: "connected" });
  });

  it("sets no error status and calls no onError for a document its checks refuse before the upload", async () => {
    const service = fakeService();
    const onError = vi.fn();
    const { result } = renderHook(() => ({ status: useConversationStatus(), controls: useConversationControls() }), { wrapper: providerFor(service, { onError }) });
    act(() => {
      result.current.controls.startSession();
    });
    await act(async () => {
      await expect(result.current.controls.prepareDocument(new Blob(["Notes"]), "notes.txt")).rejects.toBeInstanceOf(InvalidDocument);
    });
    expect(result.current.status).toEqual({ status: "connected" });
    expect(onError).not.toHaveBeenCalled();
  });

  it("counts a document the service no longer holds as removed, with no error status and no onError", async () => {
    const service = fakeService();
    const onError = vi.fn();
    service.others.push(() => Response.json({ error: "documentNotFound" }, { status: 404 }));
    const { result } = renderHook(() => ({ status: useConversationStatus(), controls: useConversationControls() }), { wrapper: providerFor(service, { onError }) });
    let conversationID = "";
    act(() => {
      conversationID = result.current.controls.startSession();
    });
    const documentID = crypto.randomUUID();
    const description = { documentID, name: "notes.txt", mediaType: "text/plain", byteLength: 5, characters: 5, readable: true };
    await act(async () => {
      await result.current.controls.removeDocument({ conversationID, file: new Blob(["Notes"]), documentID, description, sent: false });
    });
    expect(service.requests.filter((request) => request.method === "DELETE")).toHaveLength(1);
    expect(result.current.status).toEqual({ status: "connected" });
    expect(onError).not.toHaveBeenCalled();
  });

  it("calls onStatusChange only when the status changes, not when only its retry time or message does", async () => {
    const service = fakeService();
    service.turns.push(() => outer(channelError("busy", { "retry-after": "7" })));
    service.turns.push(() => outer(channelError("busy", { "retry-after": "30" })));
    service.others.push(() => Response.json({ error: "conversationNotFound" }, { status: 404 }));
    service.others.push(() => Response.json({ error: "forbidden" }, { status: 403 }));
    service.reads.push(() => json(record([])));
    const onStatusChange = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onStatusChange }) });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.deleteConversation(existingID).catch(() => undefined);
    });
    expect([result.current.status, result.current.message]).toEqual(["error", "conversationNotFound"]);
    await act(async () => {
      await result.current.deleteConversation(existingID).catch(() => undefined);
    });
    expect([result.current.status, result.current.message]).toEqual(["error", "forbidden"]);
    await act(async () => {
      await result.current.sendUserMessage("One");
    });
    const firstRetry = result.current.retryAt;
    await act(async () => {
      await result.current.sendUserMessage("Two");
    });
    expect([result.current.status, result.current.retryAt === firstRetry]).toEqual(["unavailable", false]);
    const statuses = onStatusChange.mock.calls.map(([payload]) => payload.status);
    expect(statuses.filter((status) => status === "unavailable")).toHaveLength(1);
    expect(statuses.filter((status) => status === "error")).toHaveLength(1);
    expect(statuses.filter((status, index) => status === statuses[index - 1])).toEqual([]);
  });

  it("ends the active session locally once it is deleted, and renders a stable disconnected snapshot on the server", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("Hi")]));
    service.reads.push(() => json(record([])));
    service.others.push(() => new Response(null, { status: 204 }));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let conversationID = "";
    act(() => {
      conversationID = result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
      await result.current.deleteConversation(conversationID);
    });
    expect([result.current.getID(), result.current.messages, result.current.status]).toEqual(["", [], "disconnected"]);
    function Status() {
      const { status, messages } = useConversation();
      return (
        <p>
          {status} {messages.length}
        </p>
      );
    }
    const html = renderToString(
      <ConversationProvider serviceURL="http://127.0.0.1:8787" assistantID="a" getSessionToken={async () => ({ token: "t", expiresIn: 900 })}>
        <Status />
      </ConversationProvider>,
    );
    expect(html).toContain("disconnected");
  });

  it("refuses to be used outside a provider and to send before a session starts", async () => {
    expect(() => renderHook(() => useConversation())).toThrow("ConversationProvider");
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(fakeService()) });
    await expect(result.current.sendUserMessage("Hi")).rejects.toThrow("Start a session first");
  });

  it("clears an older operation's failure on the next success even while that success starts a capability read", async () => {
    const service = fakeService();
    service.capabilitiesFail = true;
    service.others.push(() => Response.json({ error: "invalidRequest" }, { status: 400 }));
    service.others.push(() => Response.json({ conversations: [] }));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    await waitFor(() => expect(result.current.status).toBe("unavailable"));
    await act(async () => {
      await result.current.listConversations().catch(() => undefined);
    });
    service.capabilitiesFail = false;
    service.capabilitiesHeld = new Promise(() => undefined);
    await act(async () => {
      await result.current.listConversations();
    });
    expect([result.current.status, result.current.message]).toEqual(["disconnected", undefined]);
  });
});
