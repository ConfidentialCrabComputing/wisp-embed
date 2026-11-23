import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { imageFixtures } from "../../protocol/tests/fixtures/images.js";
import { entry, json, record, sse, started, storedCall } from "../../sdk/tests/helpers/scripted.js";
import { ConversationProvider } from "../src/conversationProvider.js";
import { useConversation } from "../src/useConversation.js";
import { fakeService, frames, gate, heldStream, providerFor } from "./helpers.js";

const existingID = "0F8FAD5B-D9CB-469F-A165-70867728950E";
const completed = (text: string) => [{ kind: "text.delta", text }, { kind: "turn.completed" }];
const png = new Blob([Uint8Array.from(imageFixtures.png)], { type: "image/png" });

describe("sessions", () => {
  it("lowercases a reopened id and stops a history read that would close a round once another session starts", async () => {
    const service = fakeService();
    const loaded = gate();
    const stale = () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Pay" }), entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true })]));
    service.reads.push(async () => {
      await loaded.opened;
      return stale();
    });
    service.reads.push(stale, stale);
    service.turns.push(() => sse([started("t2"), ...completed("Closed")]));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    expect(result.current.getID()).toBe(existingID.toLowerCase());
    await waitFor(() => expect(service.requests.some((request) => request.method === "GET" && request.path.includes(existingID.toLowerCase()))).toBe(true));
    act(() => {
      result.current.startSession();
    });
    loaded.open();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(service.requests.filter((request) => request.method === "POST")).toEqual([]);
  });

  it("keeps replying while a later send runs after an earlier one ended", async () => {
    const service = fakeService();
    const later = gate();
    service.turns.push(() => sse([started("t1"), ...completed("One")]));
    service.turns.push(() => heldStream(frames([started("t2"), ...completed("Two")]), later.opened));
    service.reads.push(() => json(record([])), () => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    let earlier: Promise<unknown> = Promise.resolve();
    let second: Promise<unknown> = Promise.resolve();
    act(() => {
      earlier = result.current.sendUserMessage("One");
      second = result.current.sendUserMessage("Two");
    });
    await act(async () => {
      await earlier;
    });
    await waitFor(() => expect(service.messageIDs).toHaveLength(2));
    expect(result.current.isReplying).toBe(true);
    later.open();
    await act(async () => {
      await second;
    });
    expect(result.current.isReplying).toBe(false);
  });

  it("shows a Turn whose stream broke as still replying while it runs, then its stored history", async () => {
    const service = fakeService();
    const broken = () => {
      let pulls = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls += 1;
          if (pulls > 1) {
            controller.error(new Error("dropped"));
            return;
          }
          controller.enqueue(new TextEncoder().encode(frames([started("t1")])[0] ?? ""));
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    };
    service.turns.push(broken);
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: service.messageIDs[0] })], service.messageIDs[0])));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: service.messageIDs[0] }), entry(2, "t1", { kind: "assistantMessage", text: "Stored", messageID: service.messageIDs[0] })])));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: service.messageIDs[0] }), entry(2, "t1", { kind: "assistantMessage", text: "Stored", messageID: service.messageIDs[0] })])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Hi");
    });
    await waitFor(() => expect(service.requests.filter((request) => request.method === "GET" && !request.path.endsWith("/capabilities"))).toHaveLength(1));
    expect(result.current.isReplying).toBe(true);
    await act(async () => {
      expect(await sent).toEqual({ status: "completed", text: "Stored" });
    });
    expect(result.current.messages.map((message) => [message.key, message.text])).toEqual([
      ["local:1", "Hi"],
      ["local:1:answer", "Stored"],
    ]);
    expect(service.messageIDs).toHaveLength(1);
  }, 20_000);

  it("sends images with a message and shows their metadata at once", async () => {
    const service = fakeService();
    const held = gate();
    service.turns.push(() => heldStream(frames([started("t1"), ...completed("Seen")]), held.opened));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Look", { images: [png] });
    });
    await waitFor(() => expect(result.current.messages[0]).toMatchObject({ role: "user", text: "Look", images: [{ mediaType: "image/png", byteLength: png.size, position: 0 }] }));
    await waitFor(() => expect(service.messageIDs).toHaveLength(1));
    held.open();
    await act(async () => {
      await sent;
    });
    const body = JSON.parse(service.requests.find((request) => request.method === "POST")?.body ?? "{}") as { message: { images?: unknown[] } };
    expect(body.message.images).toEqual([{ mediaType: "image/png", data: expect.any(String) }]);
  });

  it("publishes an operation's error only while it is the latest operation", async () => {
    const service = fakeService();
    const refused = gate();
    service.others.push(async () => {
      await refused.opened;
      return Response.json({ error: "conversationNotFound" }, { status: 404 });
    });
    service.others.push(() => Response.json({ conversations: [] }));
    const onError = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onError }) });
    let deletion: Promise<unknown> = Promise.resolve();
    act(() => {
      deletion = result.current.deleteConversation("00000000-0000-4000-8000-000000000009").catch(() => undefined);
    });
    await waitFor(() => expect(service.requests.some((request) => request.method === "DELETE")).toBe(true));
    await act(async () => {
      await result.current.listConversations();
    });
    refused.open();
    await act(async () => {
      await deletion;
    });
    expect([result.current.status, onError.mock.calls.map(([message]) => message)]).toEqual(["disconnected", ["conversationNotFound"]]);
  });

  it("reads capabilities again from a new client, never applying an older client's answer", async () => {
    const first = fakeService();
    const held = gate();
    first.capabilitiesHeld = held.opened;
    const second = fakeService();
    second.dictation = true;
    let fetcher = first.fetch;
    function Wrapper({ children }: { children: React.ReactNode }) {
      return (
        <ConversationProvider serviceURL="http://127.0.0.1:8787" assistantID="a" getSessionToken={async () => ({ token: "wst_test", expiresIn: 900 })} fetch={fetcher} verification="off">
          {children}
        </ConversationProvider>
      );
    }
    const { result, rerender } = renderHook(() => useConversation(), { wrapper: Wrapper });
    await waitFor(() => expect(first.requests.some((request) => request.path.endsWith("/capabilities"))).toBe(true));
    fetcher = second.fetch;
    rerender();
    await waitFor(() => expect(result.current.capabilities?.dictation).toBe(true));
    held.open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(result.current.capabilities?.dictation).toBe(true);
  });
});

