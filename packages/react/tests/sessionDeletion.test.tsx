import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { entry, json, record, sse, started } from "../../sdk/tests/helpers/scripted.js";
import { useConversation } from "../src/useConversation.js";
import { fakeService, frames, gate, heldStream, providerFor } from "./helpers.js";
import { completed, posts, switchable } from "./sessionHelpers.js";

describe("a session's creation, deletion and ending", () => {
  it("aborts a Contextual Update of a session left, never showing its failure in the next session", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("Stored")]));
    service.reads.push(() => json(record([])));
    const refused = gate();
    service.others.push(async () => {
      await refused.opened;
      return Response.json({ error: "conversationNotFound" }, { status: 404 });
    });
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    let update: Promise<unknown> = Promise.resolve();
    act(() => {
      update = result.current.sendContextualUpdate("Selected").catch((error: unknown) => error);
    });
    await waitFor(() => expect(service.requests.some((request) => request.path.endsWith("/contextual-updates"))).toBe(true));
    act(() => {
      result.current.startSession();
    });
    refused.open();
    await act(async () => {
      expect(await update).toMatchObject({ reason: "aborted" });
    });
    expect(result.current.status).toBe("connected");
  });

  it("ends a never-created Conversation locally when it is deleted, without a request", async () => {
    const service = fakeService();
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let conversationID = "";
    act(() => {
      conversationID = result.current.startSession();
    });
    await act(async () => {
      await result.current.deleteConversation(conversationID);
    });
    expect([result.current.getID(), service.requests.filter((request) => request.method === "DELETE")]).toEqual(["", []]);
  });

  it("ends a Conversation whose creating Turn was rolled back locally when it is deleted, without a request or an error", async () => {
    const service = fakeService();
    service.turns.push(() => sse([{ kind: "turn.limit", scope: "endUserDay", retryAt: "2026-11-24T00:00:00.000Z" }]));
    service.reads.push(() => Response.json({ error: "conversationNotFound" }, { status: 404 }));
    service.reads.push(() => Response.json({ error: "conversationNotFound" }, { status: 404 }));
    const onError = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onError }) });
    let conversationID = "";
    act(() => {
      conversationID = result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    await act(async () => {
      await result.current.deleteConversation(conversationID);
    });
    expect([result.current.getID(), service.requests.filter((request) => request.method === "DELETE"), onError.mock.calls.map(([message]) => message)]).toEqual(["", [], ["limit"]]);
  });

  it("refuses a deletion whose client changed during its probe, sending nothing on the new client", async () => {
    const first = fakeService();
    first.turns.push(() => heldStream(frames([started("t1"), ...completed("Lost")]), new Promise(() => undefined), 0));
    first.reads.push(() => new Promise(() => undefined));
    const second = fakeService();
    second.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" })])));
    const { result, replace } = switchable(first);
    let conversationID = "";
    act(() => {
      conversationID = result.current.startSession();
    });
    act(() => {
      void result.current.sendUserMessage("Hi").catch(() => undefined);
    });
    await waitFor(() => expect(first.messageIDs).toHaveLength(1));
    let deletion: Promise<unknown> = Promise.resolve();
    act(() => {
      deletion = result.current.deleteConversation(conversationID).catch((error: unknown) => error);
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    replace(second);
    expect(await deletion).toMatchObject({ reason: "aborted" });
    expect(second.requests.filter((request) => request.method === "DELETE")).toEqual([]);
  });

  it("lets a send admitted after an older deletion started outrank that deletion's failure", async () => {
    const service = fakeService();
    const refused = gate();
    service.others.push(async () => {
      await refused.opened;
      return Response.json({ error: "conversationNotFound" }, { status: 404 });
    });
    service.turns.push(() => sse([started("t1"), ...completed("Fine")]));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    let deletion: Promise<unknown> = Promise.resolve();
    act(() => {
      deletion = result.current.deleteConversation("00000000-0000-4000-8000-00000000000e").catch(() => undefined);
    });
    await waitFor(() => expect(service.requests.some((request) => request.method === "DELETE")).toBe(true));
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    refused.open();
    await act(async () => {
      await deletion;
    });
    expect(result.current.status).toBe("connected");
  });

  it("rejects the deletion of a session left meanwhile without an error for the session that replaced it", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("Stored")]));
    service.reads.push(() => json(record([])));
    const refused = gate();
    service.others.push(async () => {
      await refused.opened;
      return Response.json({ error: "conversationNotFound" }, { status: 404 });
    });
    const onError = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onError }) });
    let first = "";
    act(() => {
      first = result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    let deletion: Promise<unknown> = Promise.resolve();
    act(() => {
      deletion = result.current.deleteConversation(first).catch((error: unknown) => error);
    });
    await waitFor(() => expect(service.requests.some((request) => request.method === "DELETE")).toBe(true));
    act(() => {
      result.current.startSession();
    });
    refused.open();
    await act(async () => {
      expect(await deletion).toMatchObject({ code: "conversationNotFound" });
    });
    expect([result.current.status, onError.mock.calls]).toEqual(["connected", []]);
  });

  it("deletes a Conversation whose creating Turn was still on its way and then stored it", async () => {
    const service = fakeService();
    const released = gate();
    let stored = false;
    service.turns.push(() => heldStream(frames([started("t1"), ...completed("Late")]), released.opened.then(() => {
      stored = true;
    }), 0));
    service.reads.push(() => {
      if (stored) {
        return json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" })]));
      }
      return Response.json({ error: "conversationNotFound" }, { status: 404 });
    });
    service.reads.push(() => json(record([])));
    service.others.push(() => new Response(null, { status: 204 }));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let conversationID = "";
    act(() => {
      conversationID = result.current.startSession();
    });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Hi");
    });
    await waitFor(() => expect(service.messageIDs).toHaveLength(1));
    let deletion: Promise<unknown> = Promise.resolve();
    act(() => {
      deletion = result.current.deleteConversation(conversationID);
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    released.open();
    await act(async () => {
      await sent;
      await deletion;
    });
    expect(service.requests.filter((request) => request.method === "DELETE")).toHaveLength(1);
  });

  it("never recreates a Conversation ended locally before it was stored when its id is opened again", async () => {
    const service = fakeService();
    service.reads.push(() => Response.json({ error: "conversationNotFound" }, { status: 404 }));
    service.turns.push(() => Response.json({ error: "conversationNotFound" }, { status: 404 }));
    service.reads.push(() => Response.json({ error: "conversationNotFound" }, { status: 404 }));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let conversationID = "";
    act(() => {
      conversationID = result.current.startSession();
    });
    await act(async () => {
      await result.current.sendContextualUpdate("Queued");
      await result.current.deleteConversation(conversationID);
    });
    act(() => {
      result.current.startSession({ conversationID });
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    expect(posts(service).map((request) => JSON.parse(request.body) as Record<string, unknown>)).toEqual([{ messageID: expect.any(String), message: { text: "Hi" } }]);
  });
});
