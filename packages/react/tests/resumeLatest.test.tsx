import { act, renderHook, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import { entry, json, record, sse, started } from "../../sdk/tests/helpers/scripted.js";
import { useConversation } from "../src/useConversation.js";
import { fakeService, gate, providerFor } from "./helpers.js";
import type { FakeService } from "./helpers.js";
import { completed, existingID, posts, switchable } from "./sessionHelpers.js";

const listed = (conversationIDs: string[]) => json({ conversations: conversationIDs.map((conversationID) => ({ conversationID, title: "Earlier", createdAt: "x", lastMessageAt: "x" })) });
const lists = (service: FakeService) => service.requests.filter((request) => request.method === "GET" && request.path.endsWith("/conversations"));

function heldList(service: FakeService, answer: () => Response) {
  const held = gate();
  const answered = gate();
  service.others.push(async () => {
    await held.opened;
    answered.open();
    return answer();
  });
  return { open: held.open, answered: answered.opened };
}

async function settled(held: { open: () => void; answered: Promise<void> }) {
  held.open();
  await held.answered;
  await new Promise((resolve) => setTimeout(resolve, 100));
}

describe("resumeLatestConversation", () => {
  it("reopens the latest Conversation and loads its messages, connecting until then", async () => {
    const service = fakeService();
    const held = heldList(service, () => listed([existingID, "00000000-0000-4000-8000-00000000000e"]));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Earlier question" })])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let resumed: Promise<string> = Promise.resolve("");
    act(() => {
      resumed = result.current.resumeLatestConversation();
    });
    expect([result.current.isInitializing, result.current.status, result.current.getID()]).toEqual([true, "connecting", ""]);
    held.open();
    await act(async () => {
      await expect(resumed).resolves.toBe("resumed");
    });
    expect([result.current.isInitializing, result.current.getID()]).toEqual([false, existingID]);
    await waitFor(() => expect(result.current.messages.map((message) => message.text)).toEqual(["Earlier question"]));
    expect(result.current.status).toBe("connected");
  });

  it("resolves empty and opens nothing when the End User has no Conversation", async () => {
    const service = fakeService();
    service.others.push(() => listed([]));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    await act(async () => {
      await expect(result.current.resumeLatestConversation()).resolves.toBe("empty");
    });
    expect([result.current.isInitializing, result.current.status, result.current.getID()]).toEqual([false, "disconnected", ""]);
  });

  it("resolves resumed at once, with no request, when a Conversation is already open", async () => {
    const service = fakeService();
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await expect(result.current.resumeLatestConversation()).resolves.toBe("resumed");
    });
    expect([lists(service), result.current.isInitializing]).toEqual([[], false]);
  });

  it("rejects a failed list, reports it, and makes a send waiting on it fail without creating a Conversation", async () => {
    const service = fakeService();
    const held = heldList(service, () => Response.json({ error: "internalError" }, { status: 400 }));
    const onError = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onError }) });
    let resumed: Promise<unknown> = Promise.resolve();
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      resumed = result.current.resumeLatestConversation().catch((error: unknown) => error);
      sent = result.current.sendUserMessage("Hello").catch((error: unknown) => error);
    });
    held.open();
    await act(async () => {
      await expect(resumed).resolves.toMatchObject({ code: "internalError" });
      await expect(sent).resolves.toMatchObject({ code: "internalError" });
    });
    expect([posts(service), result.current.getID(), result.current.isInitializing, result.current.status, onError.mock.calls.map(([message]) => message)]).toEqual([[], "", false, "error", ["internalError"]]);
  });

  it("sends a message made during the list to the Conversation it reopens", async () => {
    const service = fakeService();
    const held = heldList(service, () => listed([existingID]));
    service.reads.push(() => json(record([])), () => json(record([])), () => json(record([])));
    service.turns.push(() => sse([started("t2"), ...completed("Welcome back")]));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      void result.current.resumeLatestConversation();
      sent = result.current.sendUserMessage("Hello again");
    });
    held.open();
    await act(async () => {
      await expect(sent).resolves.toMatchObject({ status: "completed" });
    });
    expect(posts(service).filter((request) => request.path.endsWith("/turns")).map((request) => request.path)).toEqual([expect.stringContaining(existingID)]);
  });

  it("starts one new Conversation for a message made during a list that was empty", async () => {
    const service = fakeService();
    const held = heldList(service, () => listed([]));
    service.reads.push(() => json(record([])), () => json(record([])), () => json(record([])));
    service.turns.push(() => sse([started("t1"), ...completed("Hi")]));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      void result.current.resumeLatestConversation();
      sent = result.current.sendUserMessage("Hello");
    });
    held.open();
    await act(async () => {
      await expect(sent).resolves.toMatchObject({ status: "completed" });
    });
    expect([service.messageIDs.length, result.current.getID() === "", result.current.isInitializing]).toEqual([1, false, false]);
  });

  it("lists once when StrictMode runs the effect twice", async () => {
    const service = fakeService();
    service.others.push(() => listed([existingID]));
    service.reads.push(() => json(record([])));
    const outcomes: string[] = [];
    const { result } = renderHook(
      () => {
        const conversation = useConversation();
        const { resumeLatestConversation } = conversation;
        useEffect(() => {
          void resumeLatestConversation().then((outcome) => outcomes.push(outcome));
        }, [resumeLatestConversation]);
        return conversation;
      },
      { wrapper: providerFor(service, { strict: true }), reactStrictMode: true },
    );
    await waitFor(() => expect(result.current.getID()).toBe(existingID));
    await waitFor(() => expect(outcomes).toEqual(["resumed", "resumed"]));
    expect(lists(service)).toHaveLength(1);
  });

  it("keeps a Conversation started during a list that never ends, rejects the resume with aborted, and sends a waiting message there", async () => {
    const service = fakeService();
    heldList(service, () => listed([existingID]));
    service.reads.push(() => json(record([])), () => json(record([])), () => json(record([])));
    service.turns.push(() => sse([started("t1"), ...completed("Hi")]));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let resumed: Promise<unknown> = Promise.resolve();
    let sent: Promise<unknown> = Promise.resolve();
    let startedID = "";
    act(() => {
      resumed = result.current.resumeLatestConversation().catch((error: unknown) => error);
      sent = result.current.sendUserMessage("Hello");
    });
    await waitFor(() => expect(lists(service)).toHaveLength(1));
    act(() => {
      startedID = result.current.startSession();
    });
    expect(result.current.isInitializing).toBe(false);
    await act(async () => {
      await expect(resumed).resolves.toMatchObject({ reason: "aborted" });
      await expect(sent).resolves.toMatchObject({ status: "completed" });
    });
    expect([result.current.getID(), posts(service).filter((request) => request.path.endsWith("/turns")).map((request) => request.path)]).toEqual([startedID, [expect.stringContaining(startedID)]]);
  });

  it("lists again on the new client when the provider reconnects during the list", async () => {
    const first = fakeService();
    heldList(first, () => listed([]));
    const second = fakeService();
    second.others.push(() => listed([existingID]));
    second.reads.push(() => json(record([])));
    const { result, replace } = switchable(first);
    let resumed: Promise<string> = Promise.resolve("");
    act(() => {
      resumed = result.current.resumeLatestConversation();
    });
    await waitFor(() => expect(lists(first)).toHaveLength(1));
    act(() => {
      replace(second);
    });
    await act(async () => {
      await expect(resumed).resolves.toBe("resumed");
    });
    expect([lists(second).length, result.current.getID()]).toEqual([1, existingID]);
  });

  it("rejects the resume and a waiting send with aborted, and lists nothing, when endSession() is called in the same tick", async () => {
    const service = fakeService();
    const held = heldList(service, () => listed([existingID]));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let resumed: Promise<unknown> = Promise.resolve();
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      resumed = result.current.resumeLatestConversation().catch((error: unknown) => error);
      sent = result.current.sendUserMessage("Hello").catch((error: unknown) => error);
      result.current.endSession();
    });
    await act(async () => {
      await expect(resumed).resolves.toMatchObject({ reason: "aborted" });
      await expect(sent).resolves.toMatchObject({ reason: "aborted" });
    });
    held.open();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect([result.current.getID(), result.current.isInitializing, result.current.status, lists(service)]).toEqual(["", false, "disconnected", []]);
  });

  it("starts one Conversation for two messages made during a list that was empty", async () => {
    const service = fakeService();
    const held = heldList(service, () => listed([]));
    service.reads.push(() => json(record([])), () => json(record([])), () => json(record([])), () => json(record([])));
    service.turns.push(() => sse([started("t1"), ...completed("One")]), () => sse([started("t2"), ...completed("Two")]));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let first: Promise<unknown> = Promise.resolve();
    let second: Promise<unknown> = Promise.resolve();
    act(() => {
      void result.current.resumeLatestConversation();
      first = result.current.sendUserMessage("One");
      second = result.current.sendUserMessage("Two");
    });
    held.open();
    await act(async () => {
      await Promise.all([first, second]);
    });
    const turnPaths = posts(service).filter((request) => request.path.endsWith("/turns")).map((request) => request.path);
    expect([turnPaths.length, new Set(turnPaths).size]).toEqual([2, 1]);
  });

  it("ignores a list that fails after startSession() won over the resume", async () => {
    const service = fakeService();
    const held = heldList(service, () => Response.json({ error: "internalError" }, { status: 400 }));
    const onError = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onError }) });
    let resumed: Promise<unknown> = Promise.resolve();
    act(() => {
      resumed = result.current.resumeLatestConversation().catch((error: unknown) => error);
    });
    await waitFor(() => expect(lists(service)).toHaveLength(1));
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await resumed;
    });
    await act(async () => {
      await settled(held);
    });
    expect([onError.mock.calls, result.current.status]).toEqual([[], "connected"]);
  });

  it("rejects a waiting send with aborted when endSession() follows the reopening at once", async () => {
    const service = fakeService();
    service.others.push(() => listed([existingID]));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      void result.current.resumeLatestConversation().then(() => result.current.endSession());
      sent = result.current.sendUserMessage("Hello").catch((error: unknown) => error);
    });
    await act(async () => {
      await expect(sent).resolves.toMatchObject({ reason: "aborted" });
    });
    expect([posts(service), result.current.getID()]).toEqual([[], ""]);
  });

  it("rejects a waiting send with aborted, and starts nothing, when endSession() follows an empty list at once", async () => {
    const service = fakeService();
    service.others.push(() => listed([]));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      void result.current.resumeLatestConversation().then(() => result.current.endSession());
      sent = result.current.sendUserMessage("Hello").catch((error: unknown) => error);
    });
    await act(async () => {
      await expect(sent).resolves.toMatchObject({ reason: "aborted" });
    });
    expect([posts(service), result.current.getID()]).toEqual([[], ""]);
  });

  it("sends a message from a sibling mount effect to the latest Conversation when it asks the resume first", async () => {
    const service = fakeService();
    service.others.push(() => listed([existingID]));
    service.reads.push(() => json(record([])), () => json(record([])), () => json(record([])));
    service.turns.push(() => sse([started("t2"), ...completed("Welcome back")]));
    const outcomes: unknown[] = [];
    renderHook(
      () => {
        const { resumeLatestConversation, getID, startSession, sendUserMessage } = useConversation();
        useEffect(() => {
          resumeLatestConversation().catch(() => undefined);
        }, [resumeLatestConversation]);
        useEffect(() => {
          void (async () => {
            if ((await resumeLatestConversation()) === "empty" && !getID()) {
              startSession();
            }
            outcomes.push(await sendUserMessage("Hello again"));
          })();
        }, [resumeLatestConversation, getID, startSession, sendUserMessage]);
      },
      { wrapper: providerFor(service) },
    );
    await waitFor(() => expect(outcomes).toEqual([expect.objectContaining({ status: "completed" })]));
    expect(posts(service).filter((request) => request.path.endsWith("/turns")).map((request) => request.path)).toEqual([expect.stringContaining(existingID)]);
  });

  it("answers empty at once, with no second list, once an empty list ran on this connection", async () => {
    const service = fakeService();
    service.others.push(() => listed([]));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    await act(async () => {
      await expect(result.current.resumeLatestConversation()).resolves.toBe("empty");
    });
    let again: Promise<string> = Promise.resolve("");
    act(() => {
      again = result.current.resumeLatestConversation();
    });
    expect(result.current.isInitializing).toBe(false);
    await act(async () => {
      await expect(again).resolves.toBe("empty");
    });
    expect(lists(service)).toHaveLength(1);
  });

  it("lists again after endSession(), so that another End User's latest Conversation reopens", async () => {
    const service = fakeService();
    const otherID = "00000000-0000-4000-8000-00000000000e";
    service.others.push(() => listed([existingID]), () => listed([otherID]));
    service.reads.push(() => json(record([])), () => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    await act(async () => {
      await expect(result.current.resumeLatestConversation()).resolves.toBe("resumed");
    });
    act(() => {
      result.current.endSession();
    });
    await act(async () => {
      await expect(result.current.resumeLatestConversation()).resolves.toBe("resumed");
    });
    expect([lists(service).length, result.current.getID()]).toEqual([2, otherID]);
  });

  it("lists again on a new connection", async () => {
    const first = fakeService();
    first.others.push(() => listed([]));
    const second = fakeService();
    second.others.push(() => listed([existingID]));
    second.reads.push(() => json(record([])));
    const { result, replace } = switchable(first);
    await act(async () => {
      await expect(result.current.resumeLatestConversation()).resolves.toBe("empty");
    });
    act(() => {
      replace(second);
    });
    await act(async () => {
      await expect(result.current.resumeLatestConversation()).resolves.toBe("resumed");
    });
    expect(result.current.getID()).toBe(existingID);
  });

  it("rejects a waiting send with aborted when endSession() runs after the send's own wait on the resume", async () => {
    const service = fakeService();
    service.others.push(() => listed([existingID]));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      const resumed = result.current.resumeLatestConversation();
      sent = result.current.sendUserMessage("Hello").catch((error: unknown) => error);
      void resumed.then(() => result.current.endSession());
    });
    await act(async () => {
      await expect(sent).resolves.toMatchObject({ reason: "aborted" });
    });
    expect([posts(service), result.current.getID()]).toEqual([[], ""]);
  });
});
