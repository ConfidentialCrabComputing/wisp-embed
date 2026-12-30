import { act, render, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { entry, json, record, sse, started, toolCall } from "../../sdk/tests/helpers/scripted.js";
import type { ToolHandler } from "@usewisp/embed-sdk/toolRound";
import { useConversation } from "../src/useConversation.js";
import type { UseConversationValue } from "../src/useConversation.js";
import { useConversationClientTool } from "../src/useConversationClientTool.js";
import { fakeService, frames, gate, heldStream, providerFor } from "./helpers.js";
import { completed, existingID, switchable } from "./sessionHelpers.js";

const busy = { status: "busy" };
const turnPosts = (service: ReturnType<typeof fakeService>) => service.requests.filter((request) => request.method === "POST" && request.path.endsWith("/turns"));

function Tool({ handler }: { handler: ToolHandler }) {
  useConversationClientTool("getBalance", handler);
  return null;
}

describe("trySendUserMessage", () => {
  it("refuses the second of two sends in the same tick, and leaves the first one's Client Tool round running", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), toolCall, { kind: "turn.toolResultsRequired" }]));
    service.turns.push(() => sse([started("t2"), ...completed("Done")]));
    service.reads.push(() => json(record([])));
    const asked = gate();
    const released = gate();
    const signals: AbortSignal[] = [];
    const handler: ToolHandler = async (_arguments, { signal }) => {
      signals.push(signal);
      asked.open();
      await released.opened;
      return { balance: 2 };
    };
    const onError = vi.fn();
    let api: UseConversationValue | undefined;
    function App() {
      api = useConversation();
      return <Tool handler={handler} />;
    }
    render(<App />, { wrapper: providerFor(service, { onError }) });
    act(() => {
      api?.startSession();
    });
    let first: Promise<unknown> = Promise.resolve();
    let second: Promise<unknown> = Promise.resolve();
    act(() => {
      first = api?.trySendUserMessage("Balance?") ?? first;
      second = api?.trySendUserMessage("Balance again?") ?? second;
    });
    expect(await second).toEqual(busy);
    await asked.opened;
    expect(await api?.trySendUserMessage("Still waiting?")).toEqual(busy);
    expect(signals[0]?.aborted).toBe(false);
    released.open();
    await act(async () => {
      expect(await first).toEqual({ status: "completed", text: "Done" });
    });
    expect(turnPosts(service)).toHaveLength(2);
    expect(api?.messages.filter((message) => message.role === "user").map((message) => message.text)).toEqual(["Balance?"]);
    expect(onError).not.toHaveBeenCalled();
    expect(api?.status).not.toBe("error");
  });

  it("refuses while a plain sendUserMessage is on its way, and sends once it settles", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("One")]));
    service.turns.push(() => sse([started("t2"), ...completed("Two")]));
    service.reads.push(() => json(record([])));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    let plain: Promise<unknown> = Promise.resolve();
    let refused: Promise<unknown> = Promise.resolve();
    act(() => {
      plain = result.current.sendUserMessage("One");
      refused = result.current.trySendUserMessage("Two");
    });
    expect(await refused).toEqual(busy);
    await act(async () => {
      await plain;
    });
    await act(async () => {
      expect(await result.current.trySendUserMessage("Two")).toEqual({ status: "completed", text: "Two" });
    });
    expect(turnPosts(service)).toHaveLength(2);
  });

  it("refuses while a reopened Conversation's history loads, and while a Turn found running in it is followed", async () => {
    const service = fakeService();
    const running = "00000000-0000-4000-8000-0000000000f1";
    const loaded = gate();
    service.reads.push(async () => {
      await loaded.opened;
      return json(record([entry(1, "t1", { kind: "endUserMessage", text: "Elsewhere", messageID: running })], running));
    });
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Elsewhere", messageID: running }), entry(2, "t1", { kind: "assistantMessage", text: "Done", messageID: running })])));
    service.turns.push(() => sse([started("t2"), ...completed("Now")]));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    expect(await result.current.trySendUserMessage("Too early")).toEqual(busy);
    loaded.open();
    await waitFor(() => expect(result.current.isReplying).toBe(true));
    expect(await result.current.trySendUserMessage("During the reply")).toEqual(busy);
    await waitFor(() => expect(result.current.isReplying).toBe(false), { timeout: 10_000 });
    await act(async () => {
      expect(await result.current.trySendUserMessage("Now")).toEqual({ status: "completed", text: "Now" });
    });
    expect(turnPosts(service)).toHaveLength(1);
  });

  it("refuses while resumeLatestConversation lists, and while a sendUserMessage that waited for it is on its way", async () => {
    const service = fakeService();
    const listed = gate();
    service.others.push(async () => {
      await listed.opened;
      return json({ conversations: [] });
    });
    service.turns.push(() => sse([started("t1"), ...completed("Hello")]));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let resumed: Promise<unknown> = Promise.resolve();
    let waiting: Promise<unknown> = Promise.resolve();
    let refused: Promise<unknown> = Promise.resolve();
    act(() => {
      resumed = result.current.resumeLatestConversation();
      refused = result.current.trySendUserMessage("Hello again");
      waiting = result.current.sendUserMessage("Hello");
    });
    expect(await refused).toEqual(busy);
    listed.open();
    await act(async () => {
      expect(await resumed).toBe("empty");
      expect(await result.current.trySendUserMessage("Right after")).toEqual(busy);
      expect(await waiting).toEqual({ status: "completed", text: "Hello" });
    });
    expect(turnPosts(service)).toHaveLength(1);
  });

  it("refuses after a reply stopped only in the page until the history shows its Turn ended, or a newer send replaces it", async () => {
    const service = fakeService();
    service.others.push(() => Response.json({ error: "notFound" }, { status: 404 }));
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Half" }]), new Promise(() => undefined), 2));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: service.messageIDs[0] })], service.messageIDs[0] ?? null)));
    service.turns.push(() => sse([started("t2"), ...completed("Override")]));
    service.reads.push(() => json(record([])));
    service.turns.push(() => sse([started("t3"), ...completed("Next")]));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Hi");
    });
    await waitFor(() => expect(result.current.reply).toBe("Half"));
    let refused: unknown;
    await act(async () => {
      expect(await result.current.stop()).toBe("local");
      await sent;
      refused = await result.current.trySendUserMessage("Too early");
    });
    expect(refused).toEqual(busy);
    await waitFor(() => expect(service.reads).toHaveLength(2));
    await act(async () => {
      expect(await result.current.sendUserMessage("Override")).toEqual({ status: "completed", text: "Override" });
    });
    await act(async () => {
      expect(await result.current.trySendUserMessage("Next")).toEqual({ status: "completed", text: "Next" });
    });
    expect(turnPosts(service)).toHaveLength(3);
  });

  it("drops the hold of a failed answer when the provider attaches a new client, which reads the history again", async () => {
    const first = fakeService();
    first.others.push(() => Response.json({ error: "notFound" }, { status: 404 }));
    first.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Half" }]), new Promise(() => undefined), 2));
    first.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: first.messageIDs[0] })], first.messageIDs[0] ?? null)));
    const { result, replace } = switchable(first);
    act(() => {
      result.current.startSession();
    });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Hi");
    });
    await waitFor(() => expect(result.current.reply).toBe("Half"));
    await act(async () => {
      await result.current.stop();
      await sent;
    });
    await waitFor(() => expect(first.reads).toHaveLength(0));
    expect(await result.current.trySendUserMessage("Too early")).toEqual(busy);
    const second = fakeService();
    second.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" }), entry(2, "t1", { kind: "assistantMessage", text: "Stored" })])));
    second.turns.push(() => sse([started("t2"), ...completed("Next")]));
    second.reads.push(() => json(record([])));
    act(() => {
      replace(second);
    });
    await waitFor(() => expect(result.current.status).toBe("connected"));
    await act(async () => {
      expect(await result.current.trySendUserMessage("Next")).toEqual({ status: "completed", text: "Next" });
    });
  });

  it("accepts a follow-up sent from onMessage as soon as the reply completes", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("First")]));
    service.reads.push(() => json(record([])));
    service.turns.push(() => sse([started("t2"), ...completed("Second")]));
    service.reads.push(() => json(record([])));
    let api: UseConversationValue | undefined;
    let followUp: Promise<unknown> | undefined;
    const onMessage = (payload: { role: string; message: string }) => {
      if (payload.role === "agent" && payload.message === "First") {
        followUp = api?.trySendUserMessage("Follow-up");
      }
    };
    function App() {
      api = useConversation();
      return null;
    }
    render(<App />, { wrapper: providerFor(service, { onMessage }) });
    act(() => {
      api?.startSession();
    });
    await act(async () => {
      expect(await api?.sendUserMessage("Hi")).toEqual({ status: "completed", text: "First" });
    });
    await act(async () => {
      expect(await followUp).toEqual({ status: "completed", text: "Second" });
    });
  });

  it("rejects, not busy, when endSession() cancels a resume that a send waits for", async () => {
    const service = fakeService();
    const listed = gate();
    service.others.push(async () => {
      await listed.opened;
      return json({ conversations: [] });
    });
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let waiting: Promise<unknown> = Promise.resolve();
    let refused: Promise<unknown> = Promise.resolve();
    act(() => {
      void result.current.resumeLatestConversation().catch(() => undefined);
      waiting = result.current.sendUserMessage("Hello").catch((error: unknown) => error);
      result.current.endSession();
      refused = result.current.trySendUserMessage("Hello again");
    });
    await expect(refused).rejects.toThrow("Start a session first");
    listed.open();
    expect(await waiting).toMatchObject({ reason: "aborted" });
  });

  it("does not count a send of the session that ended, and still rejects without a session", async () => {
    const service = fakeService();
    const held = gate();
    service.turns.push(async () => {
      await held.opened;
      return sse([started("t1"), ...completed("Old")]);
    });
    service.turns.push(() => sse([started("t2"), ...completed("New")]));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    await expect(result.current.trySendUserMessage("Nowhere")).rejects.toThrow("Start a session first");
    act(() => {
      result.current.startSession();
    });
    let old: Promise<unknown> = Promise.resolve();
    act(() => {
      old = result.current.sendUserMessage("Old").catch(() => undefined);
    });
    await waitFor(() => expect(turnPosts(service)).toHaveLength(1));
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      expect(await result.current.trySendUserMessage("New")).toEqual({ status: "completed", text: "New" });
    });
    held.open();
    await old;
  });
});
