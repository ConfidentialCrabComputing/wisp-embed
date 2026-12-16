import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { json, record, sse, started } from "../../sdk/tests/helpers/scripted.js";
import { useConversation } from "../src/useConversation.js";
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
    expect(await sent).toEqual({ status: "failed", reason: "cancelled", partialText: "Half" });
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
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted" });
    expect(service.requests.filter((request) => cancelPath.test(request.path))).toHaveLength(1);
  });

  it("holds the first send of a new session until the previous reply is cancelled", async () => {
    const service = fakeService();
    service.cancellation = true;
    const confirmed = gate();
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Old" }, { kind: "turn.completed" }]), new Promise(() => undefined), 2));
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
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Old" }, { kind: "turn.completed" }]), new Promise(() => undefined), 2));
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
});
