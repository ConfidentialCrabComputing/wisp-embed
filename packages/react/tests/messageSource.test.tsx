import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { entry, json, record, sse, started, storedCall, toolCall } from "../../sdk/tests/helpers/scripted.js";
import { useConversation } from "../src/useConversation.js";
import { fakeService, frames, gate, heldStream, providerFor } from "./helpers.js";

const existingID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const otherClientMessageID = "00000000-0000-4000-8000-000000000009";
const earlier = [entry(1, "t0", { kind: "endUserMessage", text: "Before", messageID: otherClientMessageID }), entry(2, "t0", { kind: "assistantMessage", text: "Earlier answer", messageID: otherClientMessageID })];
const sources = (messages: readonly { key: string; source: string }[]) => messages.map((message) => [message.key, message.source]);
const fromHistory = (messages: readonly { messageID?: string }[]) => messages.every((message) => message.messageID !== undefined);

describe("the source of a message", () => {
  it("marks every message of a reopened Conversation as history", async () => {
    const service = fakeService();
    service.reads.push(() => json(record(earlier)));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    expect(sources(result.current.messages)).toEqual([
      [`message:${otherClientMessageID}`, "history"],
      [`message:${otherClientMessageID}:answer`, "history"],
    ]);
  });

  it("marks a live Turn's message, round and answer as currentClient, and keeps it after the stored history replaces them", async () => {
    const service = fakeService();
    const streaming = gate();
    const reconciling = gate();
    service.reads.push(() => json(record(earlier)));
    service.turns.push(() => sse([started("t1"), toolCall, { kind: "turn.toolResultsRequired" }]));
    service.turns.push(() => heldStream(frames([started("t2"), { kind: "text.delta", text: "Done" }, { kind: "turn.completed" }]), streaming.opened));
    const stored = () =>
      json(
        record([
          ...earlier,
          entry(3, "t1", { kind: "endUserMessage", text: "Pay", messageID: service.messageIDs[0] }),
          entry(4, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: false, messageID: service.messageIDs[0] }),
          entry(5, "t2", { kind: "toolResults", results: [{ callID: storedCall.callID, outcome: { status: "error", message: "not run" } }], messageID: service.messageIDs[1] }),
          entry(6, "t2", { kind: "assistantMessage", text: "Done", messageID: service.messageIDs[1] }),
        ]),
      );
    service.reads.push(async () => {
      await reconciling.opened;
      return stored();
    }, stored);
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Pay");
    });
    await waitFor(() => expect(result.current.messages).toHaveLength(4));
    expect(sources(result.current.messages).slice(2)).toEqual([
      ["local:1", "currentClient"],
      ["turn:t1:calls", "currentClient"],
    ]);
    streaming.open();
    await act(async () => {
      await sent;
    });
    expect(result.current.messages.at(-1)).toMatchObject({ key: "local:1:answer", source: "currentClient" });
    expect(fromHistory(result.current.messages)).toBe(false);
    reconciling.open();
    await waitFor(() => expect(fromHistory(result.current.messages)).toBe(true));
    expect(sources(result.current.messages)).toEqual([
      [`message:${otherClientMessageID}`, "history"],
      [`message:${otherClientMessageID}:answer`, "history"],
      ["local:1", "currentClient"],
      ["turn:t1:calls", "currentClient"],
      ["local:1:answer", "currentClient"],
    ]);
  });

  it("keeps currentClient on the answer to a message sent from this provider that only the stored history holds, after its stream broke", async () => {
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
    const answered = () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: service.messageIDs[0] }), entry(2, "t1", { kind: "assistantMessage", text: "Stored", messageID: service.messageIDs[0] })]));
    service.reads.push(answered, answered, answered);
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Hi");
    });
    await act(async () => {
      await sent;
    });
    await waitFor(() => expect(fromHistory(result.current.messages)).toBe(true));
    expect(sources(result.current.messages)).toEqual([
      ["local:1", "currentClient"],
      ["local:1:answer", "currentClient"],
    ]);
  }, 20_000);

  it("marks as history the round of a stale round's closure that runs before a send, as the stored history does", async () => {
    const service = fakeService();
    const old = "00000000-0000-4000-8000-0000000000a3";
    const held = gate();
    service.reads.push(() => json(record([])));
    service.turns.push(() => Response.json({ error: "toolResultsRequired" }, { status: 409 }));
    service.reads.push(() => json(record([entry(1, "t0", { kind: "endUserMessage", text: "Pay", messageID: old }), entry(2, "t0", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true, messageID: old })])));
    service.turns.push(() => sse([started("tc"), toolCall, { kind: "turn.toolResultsRequired" }]));
    service.turns.push(() => heldStream(frames([started("td"), { kind: "text.delta", text: "Closure" }, { kind: "turn.completed" }]), held.opened, 2));
    service.turns.push(() => sse([started("t1"), { kind: "text.delta", text: "Real" }, { kind: "turn.completed" }]));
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
    await waitFor(() => expect(result.current.messages.some((message) => message.key === "turn:tc:calls")).toBe(true));
    expect(sources(result.current.messages)).toEqual([
      ["local:1", "currentClient"],
      ["turn:tc:calls", "history"],
    ]);
    held.open();
    await act(async () => {
      await sent;
    });
  });

  it("marks a Turn followed after a reload as history, its answer included", async () => {
    const service = fakeService();
    const asked = entry(1, "t1", { kind: "endUserMessage", text: "Still running", messageID: otherClientMessageID });
    service.reads.push(() => json(record([asked], otherClientMessageID)));
    service.reads.push(() => json(record([asked, entry(2, "t1", { kind: "assistantMessage", text: "Finished", messageID: otherClientMessageID })])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(result.current.messages).toHaveLength(1));
    expect(result.current.isReplying).toBe(true);
    await waitFor(() => expect(result.current.messages).toHaveLength(2), { timeout: 10_000 });
    expect(sources(result.current.messages)).toEqual([
      [`message:${otherClientMessageID}`, "history"],
      [`message:${otherClientMessageID}:answer`, "history"],
    ]);
  }, 20_000);
});
