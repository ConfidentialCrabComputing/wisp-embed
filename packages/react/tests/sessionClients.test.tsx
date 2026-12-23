import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { entry, json, record, sse, started, storedCall } from "../../sdk/tests/helpers/scripted.js";
import { useConversation } from "../src/useConversation.js";
import { fakeService, frames, gate, heldStream, providerFor } from "./helpers.js";
import { completed, existingID, png, posts, switchable } from "./sessionHelpers.js";

describe("a session across clients and reopenings", () => {
  it("makes a send already waiting for one client's history wait for the next client's too", async () => {
    const first = fakeService();
    first.reads.push(() => new Promise(() => undefined));
    const second = fakeService();
    const loaded = gate();
    second.reads.push(async () => {
      await loaded.opened;
      return json(record([]));
    });
    second.turns.push(() => sse([started("t1"), ...completed("After")]));
    second.reads.push(() => json(record([])));
    const { result, replace } = switchable(first);
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Hi");
    });
    await waitFor(() => expect(first.requests.some((request) => request.path.includes(existingID))).toBe(true));
    replace(second);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(posts(second)).toEqual([]);
    loaded.open();
    await act(async () => {
      await sent;
    });
    expect(posts(second)).toHaveLength(1);
  });

  it("follows a stored session's Turn running elsewhere after a client change, through a failed poll", async () => {
    const first = fakeService();
    first.turns.push(() => sse([started("t1"), ...completed("Mine")]));
    const mine = () => [entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: first.messageIDs[0] }), entry(2, "t1", { kind: "assistantMessage", text: "Mine", messageID: first.messageIDs[0] })];
    first.reads.push(() => json(record(mine())));
    const second = fakeService();
    const running = "00000000-0000-4000-8000-0000000000f2";
    second.reads.push(() => json(record([...mine(), entry(3, "t2", { kind: "endUserMessage", text: "Other tab", messageID: running })], running)));
    second.reads.push(() => Response.json({ error: "internalError" }, { status: 500 }));
    second.reads.push(() => json(record([...mine(), entry(3, "t2", { kind: "endUserMessage", text: "Other tab", messageID: running }), entry(4, "t2", { kind: "assistantMessage", text: "Theirs", messageID: running })])));
    const { result, replace } = switchable(first);
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    replace(second);
    await waitFor(() => expect(result.current.isReplying).toBe(true));
    await waitFor(() => expect(result.current.status).toBe("unavailable"), { timeout: 5_000 });
    expect(result.current.isReplying).toBe(true);
    await waitFor(() => expect(result.current.messages.map((message) => message.text)).toEqual(["Hi", "Mine", "Other tab", "Theirs"]), { timeout: 10_000 });
    expect([result.current.isReplying, result.current.status]).toEqual([false, "connected"]);
  }, 20_000);

  it("makes a send wait for the history read of a stored session moved to a new client", async () => {
    const first = fakeService();
    first.turns.push(() => sse([started("t1"), ...completed("One")]));
    const one = () => [entry(1, "t1", { kind: "endUserMessage", text: "One", messageID: first.messageIDs[0] }), entry(2, "t1", { kind: "assistantMessage", text: "One", messageID: first.messageIDs[0] })];
    first.reads.push(() => json(record(one())));
    const second = fakeService();
    const late = gate();
    second.reads.push(async () => {
      await late.opened;
      return json(record(one()));
    });
    second.turns.push(() => sse([started("t2"), ...completed("Two answer")]));
    second.reads.push(() => json(record([...one(), entry(3, "t2", { kind: "endUserMessage", text: "Two", messageID: second.messageIDs[0] }), entry(4, "t2", { kind: "assistantMessage", text: "Two answer", messageID: second.messageIDs[0] })])));
    const { result, replace } = switchable(first);
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("One");
    });
    replace(second);
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Two");
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(posts(second)).toEqual([]);
    late.open();
    await act(async () => {
      await sent;
    });
    expect(result.current.messages.map((message) => message.text)).toEqual(["One", "One", "Two", "Two answer"]);
  });

  it("makes a send wait until a Turn running elsewhere ends, and ends the following with the session's error when the Conversation is gone", async () => {
    const service = fakeService();
    const running = "00000000-0000-4000-8000-0000000000f3";
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Elsewhere", messageID: running })], running)));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Elsewhere", messageID: running }), entry(2, "t1", { kind: "assistantMessage", text: "Done" })])));
    service.turns.push(() => sse([started("t2"), ...completed("Mine")]));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(result.current.isReplying).toBe(true));
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Hi");
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(posts(service)).toEqual([]);
    await act(async () => {
      expect(await sent).toEqual({ status: "completed", text: "Mine" });
    });
    const gone = fakeService();
    gone.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Elsewhere", messageID: running })], running)));
    gone.reads.push(() => Response.json({ error: "conversationNotFound" }, { status: 404 }));
    const other = renderHook(() => useConversation(), { wrapper: providerFor(gone) });
    act(() => {
      other.result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(other.result.current.status).toBe("error"), { timeout: 5_000 });
    expect([other.result.current.message, other.result.current.isReplying]).toEqual(["conversationNotFound", false]);
  }, 15_000);

  it("probes a creating session again after a passing failure before claiming its creation, while its sends wait", async () => {
    const first = fakeService();
    first.turns.push(() => heldStream(frames([started("t1"), ...completed("Lost")]), new Promise(() => undefined), 0));
    const second = fakeService();
    second.reads.push(() => Response.json({ error: "internalError" }, { status: 503 }));
    second.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" })])));
    second.turns.push(() => sse([started("t2"), ...completed("Again")]));
    second.reads.push(() => json(record([])));
    const { result, replace } = switchable(first);
    act(() => {
      result.current.startSession();
    });
    act(() => {
      void result.current.sendUserMessage("Hi").catch(() => undefined);
    });
    await waitFor(() => expect(first.messageIDs).toHaveLength(1));
    replace(second);
    await act(async () => {
      await result.current.sendUserMessage("Again");
    });
    expect(posts(second).map((request) => (JSON.parse(request.body) as { createsConversation?: boolean }).createsConversation)).toEqual([undefined]);
  }, 15_000);

  it("publishes nothing while a provider tears down, and settles a send waiting for history once it unmounts", async () => {
    const service = fakeService();
    service.turns.push(() => Response.json({ error: "internalError" }, { status: 503 }));
    service.reads.push(() => json(record([])));
    const onStatusChange = vi.fn();
    const view = renderHook(() => useConversation(), { wrapper: providerFor(service, { onStatusChange }) });
    act(() => {
      view.result.current.startSession();
    });
    await act(async () => {
      await view.result.current.sendUserMessage("Hi");
    });
    expect(view.result.current.status).toBe("unavailable");
    const seen = onStatusChange.mock.calls.length;
    view.unmount();
    expect(onStatusChange.mock.calls.length).toBe(seen);
    const waiting = fakeService();
    waiting.reads.push(() => new Promise(() => undefined));
    const other = renderHook(() => useConversation(), { wrapper: providerFor(waiting) });
    act(() => {
      other.result.current.startSession({ conversationID: existingID });
    });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = other.result.current.sendUserMessage("Hi").catch((error: unknown) => error);
    });
    other.unmount();
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted", endedBy: "client" });
  });

  it("settles a Contextual Update waiting for a reopened history once the provider unmounts", async () => {
    const service = fakeService();
    service.reads.push(() => new Promise(() => undefined));
    const view = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      view.result.current.startSession({ conversationID: existingID });
    });
    let update: Promise<unknown> = Promise.resolve();
    act(() => {
      update = view.result.current.sendContextualUpdate("Selected").catch((error: unknown) => error);
    });
    view.unmount();
    const settled = await Promise.race([update, new Promise((resolve) => setTimeout(() => resolve("hung"), 1_000))]);
    expect(settled).toMatchObject({ reason: "aborted" });
  });

  it("reads a stored session moved to a new client again after a passing failure, closing a round the old client left", async () => {
    const first = fakeService();
    first.turns.push(() => sse([started("t1"), ...completed("One")]));
    first.reads.push(() => json(record([])));
    const second = fakeService();
    const stale = () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "One" }), entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true })]));
    second.reads.push(() => Response.json({ error: "internalError" }, { status: 503 }), stale, stale, () => json(record([])));
    second.turns.push(() => sse([started("t2"), ...completed("Closed")]));
    second.turns.push(() => sse([started("t3"), ...completed("Two")]));
    second.reads.push(() => json(record([])));
    const { result, replace } = switchable(first);
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("One");
    });
    replace(second);
    await act(async () => {
      await result.current.sendUserMessage("Two");
    });
    const bodies = posts(second).map((request) => JSON.parse(request.body) as { toolResults?: { results: { outcome: { status: string } }[] }; message?: unknown });
    expect(bodies.map((body) => body.toolResults?.results[0]?.outcome.status ?? "message")).toEqual(["interrupted", "message"]);
  }, 15_000);

  it("stays connecting while a reopened Conversation follows a Turn running elsewhere, and connected only once ready", async () => {
    const service = fakeService();
    const running = "00000000-0000-4000-8000-0000000000f4";
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Elsewhere", messageID: running })], running)));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Elsewhere", messageID: running }), entry(2, "t1", { kind: "assistantMessage", text: "Done" })])));
    const seen: string[] = [];
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onStatusChange: ({ status }) => seen.push(status) }) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(result.current.isReplying).toBe(true));
    expect(result.current.status).toBe("connecting");
    await waitFor(() => expect(result.current.messages.map((message) => message.text)).toEqual(["Elsewhere", "Done"]), { timeout: 5_000 });
    expect(seen).toEqual(["connecting", "connected"]);
  }, 10_000);

  it("clears a session's error once a stored session moved to a new client reads its history", async () => {
    const first = fakeService();
    first.turns.push(() => Response.json({ error: "toolResultsMismatch" }, { status: 409 }));
    first.reads.push(() => json(record([])));
    const second = fakeService();
    second.reads.push(() => json(record([])));
    const { result, replace } = switchable(first);
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    first.reads.unshift(() => json(record([])));
    await waitFor(() => expect(result.current.status).toBe("connected"));
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    expect(result.current.status).toBe("error");
    replace(second);
    await waitFor(() => expect(result.current.status).toBe("connected"));
  });

  it("drops the message of a send still waiting for its image checks when the client is replaced", async () => {
    const first = fakeService();
    const second = fakeService();
    const { result, replace } = switchable(first);
    await waitFor(() => expect(result.current.capabilities).toBeDefined());
    act(() => {
      result.current.startSession();
    });
    first.capabilitiesHeld = new Promise(() => undefined);
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Look", { images: [png] }).catch((error: unknown) => error);
    });
    await waitFor(() => expect(result.current.messages.map((message) => message.text)).toEqual(["Look"]));
    replace(second);
    await act(async () => {
      await sent;
    });
    expect(result.current.messages).toEqual([]);
  });
});
