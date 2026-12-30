import { act, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { json, record, sse, started } from "../../sdk/tests/helpers/scripted.js";
import { useSendKeepingDraft } from "../examples/guidePanels.js";
import { useConversation } from "../src/useConversation.js";
import { fakeService, frames, gate, heldStream, providerFor } from "./helpers.js";

function useComposer() {
  const [draft, setDraft] = useState("Hi");
  const conversation = useConversation();
  const send = useSendKeepingDraft(setDraft);
  return { draft, setDraft, send, conversation };
}

async function sendOnce(failure: Record<string, unknown>): Promise<string> {
  const service = fakeService();
  service.turns.push(() => sse([started("t1"), { kind: "turn.failed", failure }]));
  const { result } = renderHook(() => useComposer(), { wrapper: providerFor(service) });
  act(() => {
    result.current.conversation.startSession();
  });
  await act(async () => {
    await result.current.send("Hi");
  });
  return result.current.draft;
}

describe("the guide's send that keeps the draft", () => {
  it("keeps what the End User typed while the Turn ran", async () => {
    const service = fakeService();
    const released = gate();
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "turn.failed", failure: { reason: "modelUnavailable" } }]), released.opened, 1));
    const { result } = renderHook(() => useComposer(), { wrapper: providerFor(service) });
    act(() => {
      result.current.conversation.startSession();
    });
    let sent: Promise<void> = Promise.resolve();
    act(() => {
      sent = result.current.send("Hi");
    });
    act(() => {
      result.current.setDraft("Next question");
    });
    released.open();
    await act(async () => {
      await sent;
    });
    expect(result.current.draft).toBe("Next question");
  });

  it("puts the question back when a limit refuses it", async () => {
    const service = fakeService();
    service.turns.push(() => sse([{ kind: "turn.limit", scope: "endUserDay", retryAt: "2026-12-24T00:00:00.000Z" }]));
    const { result } = renderHook(() => useComposer(), { wrapper: providerFor(service) });
    act(() => {
      result.current.conversation.startSession();
    });
    await act(async () => {
      await result.current.send("Hi");
    });
    expect(result.current.draft).toBe("Hi");
  });

  it("puts the question back when the send rejects", async () => {
    const service = fakeService();
    const { result } = renderHook(() => useComposer(), { wrapper: providerFor(service) });
    let failure: unknown;
    await act(async () => {
      failure = await result.current.send("Hi").catch((error: unknown) => error);
    });
    expect(failure).toBeInstanceOf(Error);
    expect(result.current.draft).toBe("Hi");
  });

  it("puts the question back in the input when the Turn failed on its own and sending again can help", async () => {
    expect(await sendOnce({ reason: "modelUnavailable" })).toBe("Hi");
  });

  it("leaves the input empty when the same message cannot succeed", async () => {
    expect(await sendOnce({ reason: "contextTooLong" })).toBe("");
  });

  it("leaves the input empty when the End User stopped the reply", async () => {
    const service = fakeService();
    service.cancellation = true;
    const released = gate();
    service.turns.push(() => heldStream(frames([started("t1"), { kind: "text.delta", text: "Half" }, { kind: "turn.failed", failure: { reason: "cancelled" } }]), released.opened, 2));
    service.others.push(() => {
      released.open();
      return json({ state: "cancelled" });
    });
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useComposer(), { wrapper: providerFor(service) });
    act(() => {
      result.current.conversation.startSession();
    });
    let sent: Promise<void> = Promise.resolve();
    act(() => {
      sent = result.current.send("Hi");
    });
    await waitFor(() => expect(result.current.conversation.reply).toBe("Half"));
    await act(async () => {
      await result.current.conversation.stop();
      await sent;
    });
    expect(result.current.draft).toBe("");
  });
});
