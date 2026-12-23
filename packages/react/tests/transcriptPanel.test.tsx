import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { entry, json, record, sse, started } from "../../sdk/tests/helpers/scripted.js";
import type { Message } from "../src/conversationStore.js";
import { useConversationControls } from "../src/useConversationControls.js";
import { callState, Transcript, TranscriptMessage, TranscriptNotice } from "../examples/transcriptPanel.js";
import { fakeService, frames, gate, heldStream, providerFor } from "./helpers.js";

afterEach(() => {
  cleanup();
});

const tools: Message = {
  key: "turn:t1:calls",
  source: "currentClient",
  role: "tools",
  text: "Let me look up your order.",
  outstanding: false,
  calls: [
    { callID: "c1", name: "lookUpOrder", arguments: { orderID: "A1" }, outcome: { status: "ok", result: { total: 12 } } },
    { callID: "c2", name: "refund", arguments: {}, problem: "invalidArguments" },
  ],
};

function texts(container: HTMLElement): string[] {
  return [...container.querySelectorAll("p, li li")].map((element) => element.textContent ?? "");
}

describe("the transcript example", () => {
  it("shows the text of a round above its call labels", () => {
    const { container } = render(
      <ol>
        <TranscriptMessage message={tools} />
      </ol>,
    );
    expect(texts(container)).toEqual(["Let me look up your order.", "lookUpOrder: ok", "refund: not run"]);
  });

  it("names the state of a call that has no outcome yet", () => {
    expect([callState({ callID: "c", name: "n", arguments: {} }, true), callState({ callID: "c", name: "n", arguments: {} }, false)]).toEqual(["running", "no result"]);
  });

  it("shows a failed answer's partial text with a short line, and only the line when nothing streamed", () => {
    const partial: Message = { key: "m:answer", source: "history", role: "assistant", text: "Your order is", failure: "modelFailed", failureDetail: "stalled" };
    const empty: Message = { key: "n:answer", source: "history", role: "assistant", text: "", failure: "contextTooLong" };
    const { container } = render(
      <ol>
        <TranscriptMessage message={partial} />
        <TranscriptMessage message={empty} />
      </ol>,
    );
    expect(texts(container)).toEqual(["Your order is", "The answer stopped before its end. Try again.", "This message is too long for the assistant. Send a shorter one, or start a new conversation."]);
  });

  it("shows the attachments of a message of the End User", () => {
    const sent: Message = {
      key: "local:1",
      source: "currentClient",
      role: "user",
      text: "Read these",
      images: [{ mediaType: "image/png", byteLength: 10, position: 0 }],
      documents: [{ documentID: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "invoice.pdf", mediaType: "application/pdf", byteLength: 10, characters: 5, readable: true }],
    };
    const { container } = render(
      <ol>
        <TranscriptMessage message={sent} />
      </ol>,
    );
    expect(texts(container)).toEqual(["Read these", "Attached: invoice.pdf", "Images: 1"]);
  });

  it("hides the error status only when the last message is the failed answer with the same code", () => {
    const failed: Message = { key: "m:answer", source: "currentClient", role: "assistant", text: "", failure: "modelFailed" };
    const refused: Message = { ...failed, failure: "refused" };
    const lost: Message = { ...failed, failure: "responseLost" };
    const asked: Message = { key: "n", source: "currentClient", role: "user", text: "Again", images: [], documents: [] };
    const { container, rerender } = render(<TranscriptNotice status="error" code="modelFailed" isReplying={false} last={failed} />);
    expect(container.textContent).toBe("");
    rerender(<TranscriptNotice status="error" code="turnInProgress" isReplying={false} last={refused} />);
    expect(screen.getByRole("alert").textContent).toBe("An answer is already running in this conversation. Wait for it to end, then send again.");
    rerender(<TranscriptNotice status="error" code="requestRejected" isReplying={false} last={lost} />);
    expect(screen.getByRole("alert").textContent).toBe("The connection to the assistant failed. Try again in a moment.");
    rerender(<TranscriptNotice status="error" code="modelFailed" isReplying={false} last={asked} />);
    expect(screen.getByRole("alert").textContent).toBe("The answer stopped before its end. Try again.");
    rerender(<TranscriptNotice status="error" code="conversationNotFound" isReplying={false} />);
    expect(screen.getByRole("alert").textContent).toBe("This conversation no longer exists. Start a new one.");
  });

  it("waits while an answer streams before it shows a failure again", () => {
    const { container, rerender } = render(<TranscriptNotice status="error" code="modelFailed" isReplying={true} />);
    expect(container.textContent).toBe("");
    rerender(<TranscriptNotice status="unavailable" isReplying={true} />);
    expect(container.textContent).toBe("The assistant is unavailable right now. Try again in a moment.");
  });

  it("shows no second line for a failed verification that the last answer already reports, but the unavailable status with its retry", () => {
    const failed: Message = { key: "m:answer", source: "currentClient", role: "assistant", text: "Your order", failure: "attestationFailed" };
    const { container, rerender } = render(<TranscriptNotice status="attestation_failed" isReplying={false} last={failed} />);
    expect(container.textContent).toBe("");
    rerender(<TranscriptNotice status="unavailable" isReplying={false} last={{ ...failed, failure: "streamBroken" }} />);
    expect(container.textContent).toBe("The assistant is unavailable right now. Try again in a moment.");
  });

  it("announces the failure of an answer of this provider, and not of one from the history", () => {
    const { container } = render(
      <ol>
        <TranscriptMessage message={{ key: "a", source: "currentClient", role: "assistant", text: "", failure: "modelFailed" }} />
        <TranscriptMessage message={{ key: "b", source: "history", role: "assistant", text: "", failure: "interrupted" }} />
      </ol>,
    );
    expect([...container.querySelectorAll(".failure")].map((line) => line.getAttribute("role"))).toEqual(["alert", null]);
  });

  it("shows a notice for a limit, an unavailable service and a failed verification, and none when connected", () => {
    const retryAt = "2026-12-24T00:00:00.000Z";
    const { container, rerender } = render(<TranscriptNotice status="limit" retryAt={retryAt} isReplying={false} />);
    expect(container.textContent).toBe(`You reached the usage limit. Try again after ${new Date(retryAt).toLocaleString()}.`);
    rerender(<TranscriptNotice status="unavailable" isReplying={false} />);
    expect(container.textContent).toBe("The assistant is unavailable right now. Try again in a moment.");
    rerender(<TranscriptNotice status="attestation_failed" isReplying={false} />);
    expect(container.textContent).toBe("The assistant could not verify its server. Reload the page to try again.");
    rerender(<TranscriptNotice status="connected" isReplying={false} />);
    expect(container.textContent).toBe("");
  });

  it("renders a live Turn that fails after streaming, with its partial text and one short line", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), { kind: "text.delta", text: "Your order" }, { kind: "turn.failed", failure: { reason: "modelFailed", detail: "stalled" } }]));
    const stored = () =>
      json(
        record([
          entry(1, "t1", { kind: "endUserMessage", text: "Where is my order?", messageID: service.messageIDs[0] }),
          entry(2, "t1", { kind: "turnFailed", reason: "modelFailed", detail: "stalled", partialText: "Your order", messageID: service.messageIDs[0] }),
        ]),
      );
    service.reads.push(stored, stored);
    let send: (text: string) => Promise<unknown> = async () => undefined;
    function Sender() {
      const { startSession, sendUserMessage } = useConversationControls();
      send = async (text) => {
        startSession();
        return sendUserMessage(text);
      };
      return null;
    }
    const Wrapper = providerFor(service);
    const { container } = render(
      <Wrapper>
        <Sender />
        <Transcript />
      </Wrapper>,
    );
    await act(async () => {
      await send("Where is my order?");
    });
    await waitFor(() => expect(service.requests.filter((request) => request.method === "GET" && request.path.includes("/conversations/")).length).toBeGreaterThan(0));
    await waitFor(() => expect(texts(container)).toEqual(["Where is my order?", "Your order", "The answer stopped before its end. Try again."]));
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual(["The answer stopped before its end. Try again."]);
  });

  it("keeps the error of a failed answer out of the notice while the next message is sent", async () => {
    const service = fakeService();
    const held = gate();
    service.turns.push(() => sse([started("t1"), { kind: "turn.failed", failure: { reason: "modelFailed" } }]));
    service.turns.push(() => heldStream(frames([started("t2"), { kind: "text.delta", text: "Here it is" }, { kind: "turn.completed" }]), held.opened, 2));
    const stored = () =>
      json(
        record([
          entry(1, "t1", { kind: "endUserMessage", text: "Where is my order?", messageID: service.messageIDs[0] }),
          entry(2, "t1", { kind: "turnFailed", reason: "modelFailed", messageID: service.messageIDs[0] }),
        ]),
      );
    service.reads.push(stored, stored, stored);
    let controls: ReturnType<typeof useConversationControls> | undefined;
    function Sender() {
      controls = useConversationControls();
      return null;
    }
    const Wrapper = providerFor(service);
    const { container } = render(
      <Wrapper>
        <Sender />
        <Transcript />
      </Wrapper>,
    );
    act(() => {
      controls?.startSession();
    });
    await act(async () => {
      await controls?.sendUserMessage("Where is my order?");
    });
    await waitFor(() => expect(container.querySelectorAll("li")[1]?.textContent).toBe("The answer stopped before its end. Try again."));
    await waitFor(() => expect(service.requests.filter((request) => request.method === "GET" && request.path.includes("/conversations/")).length).toBeGreaterThan(0));
    let second: Promise<unknown> = Promise.resolve();
    act(() => {
      second = controls?.sendUserMessage("Try again") ?? Promise.resolve();
    });
    await waitFor(() => expect(container.querySelector("ol")?.lastElementChild?.textContent).toBe("Here it is"));
    expect([...(container.querySelector("ol")?.children ?? [])].map((item) => item.textContent)).toEqual(["Where is my order?", "The answer stopped before its end. Try again.", "Try again", "Here it is"]);
    expect(screen.getAllByRole("alert").map((alert) => alert.closest("section > p") === null)).toEqual([true]);
    held.open();
    await act(async () => {
      await second;
    });
  });
});
