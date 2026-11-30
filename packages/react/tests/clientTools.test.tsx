import { act, render, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { entry, json, record, sse, started, storedCall, toolCall } from "../../sdk/tests/helpers/scripted.js";
import type { ToolHandler } from "@usewisp/embed-sdk/toolRound";
import { ConversationProvider } from "../src/conversationProvider.js";
import { useConversation } from "../src/useConversation.js";
import type { UseConversationValue } from "../src/useConversation.js";
import { useConversationClientTool } from "../src/useConversationClientTool.js";
import { useConversationStatus } from "../src/useConversationStatus.js";
import { fakeService, providerFor } from "./helpers.js";

const roundEnd = { kind: "turn.toolResultsRequired" };
const completed = (text: string) => [{ kind: "text.delta", text }, { kind: "turn.completed" }];
const resultsOf = (body: string) => (JSON.parse(body) as { toolResults: { results: unknown[] } }).toolResults.results;

describe("useConversationClientTool", () => {
  it("runs the handler of the latest render with the call's arguments and a signal, shows the round with its results, and stops serving the tool once unmounted", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), toolCall, roundEnd]));
    service.turns.push(() => sse([started("t2"), ...completed("Done")]));
    service.reads.push(() =>
      json(
        record([
          entry(1, "t1", { kind: "endUserMessage", text: "Balance?", messageID: service.messageIDs[0] }),
          entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: false }),
          entry(3, "t2", { kind: "toolResults", results: [{ callID: "c1", outcome: { status: "ok", result: { balance: 2 } } }] }),
          entry(4, "t2", { kind: "assistantMessage", text: "Done" }),
        ]),
      ),
    );
    service.turns.push(() => sse([started("t3"), toolCall, roundEnd]));
    service.turns.push(() => sse([started("t4"), ...completed("Without it")]));
    service.reads.push(() => json(record([])));
    const seen: unknown[] = [];
    let api: UseConversationValue | undefined;
    function App({ balance, mounted }: { balance: number; mounted: boolean }) {
      api = useConversation();
      const handler: ToolHandler = (args, context) => {
        seen.push([args, context.signal instanceof AbortSignal]);
        return { balance };
      };
      return <>{mounted && <Tool handler={handler} />}</>;
    }
    const view = render(<App balance={1} mounted />, { wrapper: providerFor(service) });
    view.rerender(<App balance={2} mounted />);
    act(() => {
      api?.startSession();
    });
    await act(async () => {
      expect(await api?.sendUserMessage("Balance?")).toEqual({ status: "completed", text: "Done" });
    });
    expect(seen).toEqual([[{ currency: "EUR" }, true]]);
    expect(api?.messages[1]).toMatchObject({ key: "turn:t1:calls", role: "tools", calls: [{ callID: "c1", name: "getBalance", outcome: { status: "ok", result: { balance: 2 } } }] });
    view.rerender(<App balance={3} mounted={false} />);
    await act(async () => {
      await api?.sendUserMessage("Again");
    });
    const turns = service.requests.filter((request) => request.path.endsWith("/turns"));
    expect([resultsOf(turns[1]?.body ?? ""), resultsOf(turns[3]?.body ?? "")]).toEqual([
      [{ callID: "c1", outcome: { status: "ok", result: { balance: 2 } } }],
      [{ callID: "c1", outcome: { status: "error", message: expect.any(String) } }],
    ]);
    expect(seen).toHaveLength(1);
  });

  it("throws in every build when two mounted components serve the same tool", () => {
    const service = fakeService();
    expect(() =>
      renderHook(
        () => {
          useConversationClientTool("getBalance", () => 1);
          useConversationClientTool("getBalance", () => 2);
        },
        { wrapper: providerFor(service) },
      ),
    ).toThrow('The Client Tool "getBalance" is already registered');
  });
});

function Tool({ handler }: { handler: ToolHandler }) {
  useConversationClientTool("getBalance", handler);
  return null;
}

describe("a provider under StrictMode", () => {
  it("leaves one live client with its Client Tools and status subscription attached after setup, cleanup and setup", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), toolCall, roundEnd]));
    service.turns.push(() => sse([started("t2"), ...completed("Paid")]));
    service.reads.push(() => json(record([])));
    service.turns.push(() => sse([{ kind: "turn.limit", scope: "endUserDay", retryAt: "2026-11-24T00:00:00.000Z" }]));
    service.reads.push(() => json(record([])));
    const handler = vi.fn(() => ({ paid: true }));
    const onError = vi.fn();
    const { result } = renderHook(
      () => {
        useConversationClientTool("getBalance", handler);
        return { conversation: useConversation(), status: useConversationStatus() };
      },
      { wrapper: providerFor(service, { strict: true, onError }) },
    );
    await waitFor(() => expect(result.current.conversation.capabilities).toBeDefined());
    act(() => {
      result.current.conversation.startSession();
    });
    await act(async () => {
      expect(await result.current.conversation.sendUserMessage("Pay")).toEqual({ status: "completed", text: "Paid" });
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(resultsOf(service.requests.filter((request) => request.path.endsWith("/turns"))[1]?.body ?? "")).toEqual([{ callID: "c1", outcome: { status: "ok", result: { paid: true } } }]);
    await act(async () => {
      await result.current.conversation.sendUserMessage("Again");
    });
    expect(result.current.status.status).toBe("limit");
    expect(onError.mock.calls.map(([message]) => message)).toEqual(["limit"]);
  });
});

describe("a provider's client", () => {
  it("is replaced when the service changes, keeping the session it serves", async () => {
    const first = fakeService();
    const second = fakeService();
    second.turns.push(() => sse([started("t1"), ...completed("Moved")]));
    second.reads.push(() => json(record([])));
    let fetcher = first.fetch;
    function Wrapper({ children }: { children: React.ReactNode }) {
      return (
        <ConversationProvider serviceURL="http://127.0.0.1:8787" assistantID="a" getSessionToken={async () => ({ token: "wst_test", expiresIn: 900 })} fetch={fetcher} verification="off">
          {children}
        </ConversationProvider>
      );
    }
    const { result, rerender } = renderHook(() => useConversation(), { wrapper: Wrapper });
    let conversationID = "";
    act(() => {
      conversationID = result.current.startSession();
    });
    fetcher = second.fetch;
    rerender();
    await act(async () => {
      expect(await result.current.sendUserMessage("Hi")).toEqual({ status: "completed", text: "Moved" });
    });
    expect([result.current.getID(), first.messageIDs, JSON.parse(second.requests.find((request) => request.method === "POST")?.body ?? "{}").createsConversation]).toEqual([conversationID, [], true]);
  });
});
