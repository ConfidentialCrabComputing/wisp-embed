import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { json, record, sse, started } from "../../sdk/tests/helpers/scripted.js";
import { useConversation } from "../src/useConversation.js";
import { useConversationClientTool } from "../src/useConversationClientTool.js";
import { fakeService, frames, gate, heldStream, providerFor } from "./helpers.js";

const cancelPath = /\/turns\/cancel$/;

describe("stopping a reply", () => {
  it("cancels the running Turn on the service and shows the partial answer as stopped, not as an error", async () => {
    const service = fakeService();
    service.cancellation = true;
    const released = gate();
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Half" }, { kind: "turn.failed", failure: { reason: "cancelled" } }]), released.opened, 2));
    service.others.push(() => {
      released.open();
      return json({ state: "cancelled" });
    });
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
    let stopped: unknown;
    await act(async () => {
      stopped = await result.current.stop();
    });
    expect(stopped).toBe("cancelled");
    expect(await sent).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser", partialText: "Half" });
    expect(service.requests.some((request) => cancelPath.test(request.path) && JSON.parse(request.body).messageID === service.messageIDs[0])).toBe(true);
    expect(result.current.status).not.toBe("error");
    expect(result.current.isReplying).toBe(false);
    expect(result.current.messages.at(-1)).toMatchObject({ role: "assistant", text: "Half", failure: "cancelled" });
  });

  it("answers idle with nothing running, and only stops waiting locally when the service cannot cancel", async () => {
    const service = fakeService();
    service.others.push(() => Response.json({ error: "notFound" }, { status: 404 }));
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Half" }, { kind: "turn.completed" }]), new Promise(() => undefined), 2));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    expect(await result.current.stop()).toBe("idle");
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Hi");
    });
    await waitFor(() => expect(result.current.reply).toBe("Half"));
    let stopped: unknown;
    await act(async () => {
      stopped = await result.current.stop();
    });
    expect(stopped).toBe("local");
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted", endedBy: "endUser" });
    expect(service.requests.filter((request) => cancelPath.test(request.path))).toHaveLength(1);
  });

  it("holds the first send of a new session until the previous reply is cancelled", async () => {
    const service = fakeService();
    service.cancellation = true;
    const confirmed = gate();
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Old" }, { kind: "turn.failed", failure: { reason: "cancelled" } }]), confirmed.opened, 2));
    service.others.push(async () => {
      await confirmed.opened;
      return json({ state: "cancelled" });
    });
    service.turns.push(() => sse([started("t2"), { kind: "text.delta", text: "New" }, { kind: "turn.completed" }]));
    service.reads.push(() => json(record([])), () => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    act(() => {
      void result.current.sendUserMessage("Old");
    });
    await waitFor(() => expect(result.current.reply).toBe("Old"));
    act(() => {
      result.current.startSession({ cancelRunning: true });
    });
    let next: Promise<unknown> = Promise.resolve();
    act(() => {
      next = result.current.sendUserMessage("New");
    });
    await waitFor(() => expect(service.requests.some((request) => cancelPath.test(request.path))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(service.messageIDs).toHaveLength(1);
    confirmed.open();
    expect(await next).toEqual({ status: "completed", text: "New" });
    expect(service.messageIDs).toHaveLength(2);
  });
  it("holds the first send after endSession({cancelRunning}) and a new session until the reply is cancelled", async () => {
    const service = fakeService();
    service.cancellation = true;
    const confirmed = gate();
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Old" }, { kind: "turn.failed", failure: { reason: "cancelled" } }]), confirmed.opened, 2));
    service.others.push(async () => {
      await confirmed.opened;
      return json({ state: "cancelled" });
    });
    service.turns.push(() => sse([started("t2"), { kind: "text.delta", text: "New" }, { kind: "turn.completed" }]));
    service.reads.push(() => json(record([])), () => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    act(() => {
      void result.current.sendUserMessage("Old");
    });
    await waitFor(() => expect(result.current.reply).toBe("Old"));
    act(() => {
      result.current.endSession({ cancelRunning: true });
      result.current.startSession();
    });
    let next: Promise<unknown> = Promise.resolve();
    act(() => {
      next = result.current.sendUserMessage("New");
    });
    await waitFor(() => expect(service.requests.some((request) => cancelPath.test(request.path))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(service.messageIDs).toHaveLength(1);
    confirmed.open();
    expect(await next).toEqual({ status: "completed", text: "New" });
    expect(service.messageIDs).toHaveLength(2);
  });
  it("cancels the Turn a reopened Conversation runs when it is left during its first read", async () => {
    const service = fakeService();
    service.cancellation = true;
    const running = "6f1c2f9e-2a4b-4c1d-9e8f-0a1b2c3d4e5f";
    const loaded = gate();
    service.reads.push(async () => {
      await loaded.opened;
      return json(record([], running));
    });
    service.reads.push(() => json(record([], running)));
    service.others.push(() => json({ state: "cancelled" }));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: "0f8fad5b-d9cb-469f-a165-70867728950e" });
    });
    await waitFor(() => expect(service.requests.some((request) => request.method === "GET" && request.path.includes("0f8fad5b"))).toBe(true));
    act(() => {
      result.current.startSession({ cancelRunning: true });
    });
    await waitFor(() => expect(service.requests.some((request) => cancelPath.test(request.path) && JSON.parse(request.body).messageID === running)).toBe(true));
    loaded.open();
  });
  it("closes a Client Tool round as cancelled when the End User switches Conversation during it", async () => {
    const service = fakeService();
    service.cancellation = true;
    service.turns.push(() => sse([started("t1"), { kind: "tool.call", callID: "c1", name: "getBalance", arguments: {} }, { kind: "turn.toolResultsRequired" }]));
    service.others.push(() => json({ state: "finished" }));
    service.turns.push(() => sse([started("t2"), { kind: "turn.failed", failure: { reason: "cancelled" } }]));
    const running = gate();
    const { result } = renderHook(
      () => {
        useConversationClientTool("getBalance", () => {
          running.open();
          return new Promise(() => undefined);
        });
        return useConversation();
      },
      { wrapper: providerFor(service) },
    );
    act(() => {
      result.current.startSession();
    });
    act(() => {
      void result.current.sendUserMessage("Balance?");
    });
    await running.opened;
    act(() => {
      result.current.startSession({ cancelRunning: true });
    });
    await waitFor(() => expect(service.requests.some((request) => request.body.includes('"cancelled":true'))).toBe(true), { timeout: 5_000 });
  }, 10_000);
  it("leaves an idle session with cancelRunning without a request, so a Turn another page runs keeps running", async () => {
    const service = fakeService();
    service.cancellation = true;
    service.turns.push(() => sse([started("t1"), { kind: "text.delta", text: "Done" }, { kind: "turn.completed" }]));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    await waitFor(() => expect(service.requests.some((request) => request.method === "GET" && request.path.includes("/conversations/"))).toBe(true));
    const before = service.requests.length;
    act(() => {
      result.current.startSession({ cancelRunning: true });
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(service.requests.slice(before).filter((request) => request.method === "POST" || request.path.includes("/conversations/"))).toEqual([]);
  });
  it("reads a reopened Conversation only once the reply it switched from is cancelled", async () => {
    const service = fakeService();
    service.cancellation = true;
    const confirmed = gate();
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Old" }, { kind: "turn.failed", failure: { reason: "cancelled" } }]), confirmed.opened, 2));
    service.others.push(async () => {
      await confirmed.opened;
      return json({ state: "cancelled" });
    });
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    act(() => {
      void result.current.sendUserMessage("Old");
    });
    await waitFor(() => expect(result.current.reply).toBe("Old"));
    act(() => {
      result.current.startSession({ conversationID: "0f8fad5b-d9cb-469f-a165-70867728950e", cancelRunning: true });
    });
    const reopened = () => service.requests.some((request) => request.method === "GET" && request.path.includes("0f8fad5b"));
    await waitFor(() => expect(service.requests.some((request) => cancelPath.test(request.path))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reopened()).toBe(false);
    confirmed.open();
    await waitFor(() => expect(reopened()).toBe(true));
  });
  it("cancels the Turn a reopened Conversation follows, not a newer one another page started meanwhile", async () => {
    const service = fakeService();
    service.cancellation = true;
    const followed = "6f1c2f9e-2a4b-4c1d-9e8f-0a1b2c3d4e5f";
    const newer = "7a2d3e4f-5b6c-4d7e-8f90-1a2b3c4d5e6f";
    service.reads.push(() => json(record([], followed)), () => json(record([], newer)), () => json(record([], newer)));
    service.others.push(() => json({ state: "finished" }), () => json({ state: "cancelled" }));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: "0f8fad5b-d9cb-469f-a165-70867728950e" });
    });
    await waitFor(() => expect(result.current.isReplying).toBe(true));
    act(() => {
      result.current.startSession({ cancelRunning: true });
    });
    await waitFor(() => expect(service.requests.some((request) => cancelPath.test(request.path))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(service.requests.filter((request) => cancelPath.test(request.path)).map((request) => JSON.parse(request.body).messageID)).toEqual([followed]);
  });
  it("lets the next session send 5 s after a switch whose cancel never gets its answer", async () => {
    const service = fakeService();
    service.cancellation = true;
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Old" }, { kind: "turn.completed" }]), new Promise(() => undefined), 2));
    service.others.push(() => new Promise<Response>(() => undefined));
    service.turns.push(() => sse([started("t2"), { kind: "text.delta", text: "New" }, { kind: "turn.completed" }]));
    service.reads.push(() => json(record([])), () => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    act(() => {
      void result.current.sendUserMessage("Old");
    });
    await waitFor(() => expect(result.current.reply).toBe("Old"));
    act(() => {
      result.current.startSession({ cancelRunning: true });
    });
    let next: Promise<unknown> = Promise.resolve();
    act(() => {
      next = result.current.sendUserMessage("New");
    });
    expect(await next).toEqual({ status: "completed", text: "New" });
    expect(service.messageIDs).toHaveLength(2);
  }, 15_000);
});
