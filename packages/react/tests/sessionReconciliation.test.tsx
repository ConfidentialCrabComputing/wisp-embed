import { act, render, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { entry, json, record, sse, started, storedCall, toolCall } from "../../sdk/tests/helpers/scripted.js";
import { ConversationProvider } from "../src/conversationProvider.js";
import { useConversation } from "../src/useConversation.js";
import { useConversationClientTool } from "../src/useConversationClientTool.js";
import type { UseConversationValue } from "../src/useConversation.js";
import { fakeService, frames, gate, heldStream, providerFor } from "./helpers.js";
import { completed, existingID, png } from "./sessionHelpers.js";

describe("a session's sends, reconciliation and status", () => {
  it("keeps a send still waiting to go out through the reconciliation of the send before it, and drops a send that failed before going out", async () => {
    const service = fakeService();
    const first = gate();
    service.turns.push(() => heldStream(frames([started("t1"), ...completed("One")]), first.opened));
    service.turns.push(() => sse([started("t2"), ...completed("Seen")]));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "One", messageID: service.messageIDs[0] }), entry(2, "t1", { kind: "assistantMessage", text: "Answer", messageID: service.messageIDs[0] })])), () => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    await waitFor(() => expect(result.current.capabilities).toBeDefined());
    act(() => {
      result.current.startSession();
    });
    let earlier: Promise<unknown> = Promise.resolve();
    act(() => {
      earlier = result.current.sendUserMessage("One");
    });
    await waitFor(() => expect(service.messageIDs).toHaveLength(1));
    const capabilities = gate();
    service.capabilitiesHeld = capabilities.opened;
    let later: Promise<unknown> = Promise.resolve();
    act(() => {
      later = result.current.sendUserMessage("Look", { images: [png] });
    });
    first.open();
    await act(async () => {
      await earlier;
    });
    await waitFor(() => expect(result.current.messages.map((message) => message.text)).toEqual(["One", "Answer", "Look"]));
    capabilities.open();
    await act(async () => {
      await later;
    });
    service.capabilitiesFail = true;
    await act(async () => {
      expect(await result.current.sendUserMessage("Broken", { images: [png] })).toMatchObject({ status: "failed" });
    });
    expect(result.current.messages.map((message) => message.text)).not.toContain("Broken");
  });

  it("reads capabilities again after a failed read once another component asks for them", async () => {
    const service = fakeService();
    service.capabilitiesFail = true;
    let api: UseConversationValue | undefined;
    function Reader() {
      api = useConversation();
      return null;
    }
    const view = render(<Reader />, { wrapper: providerFor(service) });
    await waitFor(() => expect(service.requests.filter((request) => request.path.endsWith("/capabilities"))).toHaveLength(1));
    service.capabilitiesFail = false;
    view.rerender(
      <>
        <Reader />
        <Reader />
      </>,
    );
    await waitFor(() => expect(api?.capabilities).toBeDefined());
  });

  it("reads capabilities again once the service answers again after a failed read", async () => {
    const service = fakeService();
    service.capabilitiesFail = true;
    service.others.push(() => Response.json({ conversations: [] }));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    await waitFor(() => expect(result.current.status).toBe("unavailable"));
    service.capabilitiesFail = false;
    await act(async () => {
      await result.current.listConversations();
    });
    await waitFor(() => expect(result.current.capabilities).toBeDefined());
  });

  it("keeps a message refused before it was stored, with its failure, through the reconciliation that follows", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("Stored")]));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "First", messageID: service.messageIDs[0] }), entry(2, "t1", { kind: "assistantMessage", text: "Stored", messageID: service.messageIDs[0] })])));
    service.turns.push(() => Response.json({ error: "internalError" }, { status: 503 }));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "First", messageID: service.messageIDs[0] }), entry(2, "t1", { kind: "assistantMessage", text: "Stored", messageID: service.messageIDs[0] })])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("First");
      await result.current.sendUserMessage("Refused");
    });
    expect(result.current.messages.map((message) => [message.text, "failure" in message && message.failure])).toEqual([
      ["First", false],
      ["Stored", false],
      ["Refused", false],
      ["", "refused"],
    ]);
  });

  it("keeps a round's results while the results Turn answering it is not stored, even when the Turn before it is", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), toolCall, { kind: "turn.toolResultsRequired" }]));
    service.turns.push(() => Response.json({ error: "internalError" }, { status: 503 }));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Balance?", messageID: service.messageIDs[0] }), entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true, messageID: service.messageIDs[0] })])));
    const { result } = renderHook(
      () => {
        useConversationClientTool("getBalance", () => ({ balance: 3 }));
        return useConversation();
      },
      { wrapper: providerFor(service) },
    );
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Balance?");
    });
    expect(result.current.messages.map((message) => [message.role, message.role === "tools" && message.calls[0]?.outcome?.status, "failure" in message && message.failure])).toEqual([
      ["user", false, false],
      ["tools", "ok", false],
      ["assistant", false, "refused"],
    ]);
  });

  it("shows a Turn the service answered with a server error as unavailable, reported but not kept as the session's error", async () => {
    const service = fakeService();
    service.turns.push(() => Response.json({ error: "internalError" }, { status: 503 }));
    service.reads.push(() => json(record([])));
    const onError = vi.fn();
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service, { onError }) });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    expect([result.current.status, result.current.message, onError.mock.calls.map(([message]) => message)]).toEqual(["unavailable", undefined, ["internalError"]]);
    service.others.push(() => Response.json({ conversations: [] }));
    await act(async () => {
      await result.current.listConversations();
    });
    expect(result.current.status).toBe("connected");
  });

  it("reads history again after a passing failure once a send ends, and keeps a history read that cannot succeed as the session's error", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("Stored")]));
    service.reads.push(() => Response.json({ error: "internalError" }, { status: 503 }));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: service.messageIDs[0] }), entry(2, "t1", { kind: "assistantMessage", text: "From history", messageID: service.messageIDs[0] })])));
    service.turns.push(() => sse([started("t2"), ...completed("Gone")]));
    service.reads.push(() => Response.json({ error: "conversationNotFound" }, { status: 404 }));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    await waitFor(() => expect(result.current.messages.map((message) => message.text)).toEqual(["Hi", "From history"]), { timeout: 5_000 });
    await act(async () => {
      await result.current.sendUserMessage("Again");
    });
    await waitFor(() => expect([result.current.status, result.current.message]).toEqual(["error", "conversationNotFound"]));
  }, 15_000);

  it("shows an answer under one key from its stream through its stored history, recovered or not", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), ...completed("Streamed")]));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: service.messageIDs[0] }), entry(2, "t1", { kind: "assistantMessage", text: "Streamed", messageID: service.messageIDs[0] })])));
    const keys = new Set<string>();
    const { result } = renderHook(
      () => {
        const value = useConversation();
        for (const message of value.messages) {
          if (message.role === "assistant") {
            keys.add(message.key);
          }
        }
        return value;
      },
      { wrapper: providerFor(service) },
    );
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    expect([...keys]).toEqual(["local:1:answer"]);
  });

  it("reads capabilities again after a later operation succeeds when the first read failed without a status change", async () => {
    const service = fakeService();
    service.others.push(() => Response.json({ conversations: [] }));
    let calls = 0;
    const tokens = async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error("backend down");
      }
      return { token: "wst_test", expiresIn: 900 };
    };
    function Wrapper({ children }: { children: React.ReactNode }) {
      return (
        <ConversationProvider serviceURL="http://127.0.0.1:8787" assistantID="a" getSessionToken={tokens} fetch={service.fetch} verification="off">
          {children}
        </ConversationProvider>
      );
    }
    const { result } = renderHook(() => useConversation(), { wrapper: Wrapper });
    await waitFor(() => expect(calls).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([result.current.capabilities, result.current.status]).toEqual([undefined, "error"]);
    await act(async () => {
      await result.current.listConversations();
    });
    await waitFor(() => expect(result.current.capabilities).toBeDefined());
  });

  it("keeps an earlier message refused before storage through the reconciliation of a later send that was stored", async () => {
    const service = fakeService();
    service.turns.push(() => Response.json({ error: "internalError" }, { status: 503 }));
    service.reads.push(() => json(record([])));
    service.turns.push(() => sse([started("t2"), ...completed("Stored")]));
    service.reads.push(() => json(record([entry(1, "t2", { kind: "endUserMessage", text: "Later", messageID: service.messageIDs[1] }), entry(2, "t2", { kind: "assistantMessage", text: "Stored", messageID: service.messageIDs[1] })])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Refused");
      await result.current.sendUserMessage("Later");
    });
    await waitFor(() => expect(result.current.messages.find((message) => message.text === "Later")?.messageID).toBe(service.messageIDs[1]));
    expect(result.current.messages.map((message) => message.text)).toEqual(["Refused", "", "Later", "Stored"]);
  });

  it("keys the answer to a stale round's closure apart from the answer to the message sent after it", async () => {
    const service = fakeService();
    const old = "00000000-0000-4000-8000-0000000000a1";
    const stale = () => json(record([entry(1, "t0", { kind: "endUserMessage", text: "Pay", messageID: old }), entry(2, "t0", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true, messageID: old })]));
    service.reads.push(() => json(record([])));
    service.turns.push(() => Response.json({ error: "toolResultsRequired" }, { status: 409 }));
    service.reads.push(stale);
    service.turns.push(() => sse([started("tc"), ...completed("Closure answer")]));
    service.turns.push(() => sse([started("t1"), ...completed("Real")]));
    service.reads.push(() =>
      json(
        record([
          entry(1, "t0", { kind: "endUserMessage", text: "Pay", messageID: old }),
          entry(2, "t0", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: false, messageID: old }),
          entry(3, "tc", { kind: "toolResults", results: [{ callID: "c1", outcome: { status: "interrupted", message: "x" } }], messageID: service.messageIDs[1] }),
          entry(4, "tc", { kind: "assistantMessage", text: "Closure answer", messageID: service.messageIDs[1] }),
          entry(5, "t1", { kind: "endUserMessage", text: "Hi", messageID: service.messageIDs[2] }),
          entry(6, "t1", { kind: "assistantMessage", text: "Real", messageID: service.messageIDs[2] }),
        ]),
      ),
    );
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(result.current.status).toBe("connected"));
    await act(async () => {
      expect(await result.current.sendUserMessage("Hi")).toEqual({ status: "completed", text: "Real" });
    });
    const answers = () => result.current.messages.filter((message) => message.role === "assistant").map((message) => [message.text, message.key]);
    await waitFor(() => expect(answers()).toEqual([
      ["Closure answer", `message:${service.messageIDs[1]}:answer`],
      ["Real", "local:1:answer"],
    ]));
  });
});
