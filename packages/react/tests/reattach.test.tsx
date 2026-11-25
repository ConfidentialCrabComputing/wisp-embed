import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { entry, json, record, sse, started } from "../../sdk/tests/helpers/scripted.js";
import { createConversationController } from "../src/conversationController.js";
import { ConversationProvider } from "../src/conversationProvider.js";
import { useConversation } from "../src/useConversation.js";
import { fakeService, frames, gate, heldStream, providerFor } from "./helpers.js";
import type { FakeService } from "./helpers.js";

const completed = (text: string) => [{ kind: "text.delta", text }, { kind: "turn.completed" }];
const existingID = "00000000-0000-4000-8000-00000000000c";
const turnBodies = (service: FakeService) => service.requests.filter((request) => request.method === "POST" && request.path.endsWith("/turns")).map((request) => JSON.parse(request.body) as Record<string, unknown>);

function switchable(first: FakeService) {
  let fetcher = first.fetch;
  function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <ConversationProvider serviceURL="http://127.0.0.1:8787" assistantID="a" getSessionToken={async () => ({ token: "wst_test", expiresIn: 900 })} fetch={fetcher} verification="off">
        {children}
      </ConversationProvider>
    );
  }
  const view = renderHook(() => useConversation(), { wrapper: Wrapper });
  const replace = (next: FakeService) => {
    fetcher = next.fetch;
    view.rerender();
  };
  return { ...view, replace };
}

describe("a session moved to a new client", () => {
  it("reads a Conversation whose creating Turn went out before claiming its creation again: stored, it is continued; missing, it is created", async () => {
    const cases: [string, () => Response, (boolean | undefined)[]][] = [
      ["stored", () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" })])), [undefined]],
      ["missing", () => Response.json({ error: "conversationNotFound" }, { status: 404 }), [true]],
    ];
    for (const [name, probe, claims] of cases) {
      const first = fakeService();
      first.turns.push(() => heldStream(frames([started("t1"), ...completed("Lost")]), new Promise(() => undefined), 0));
      const second = fakeService();
      second.reads.push(probe);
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
      expect(turnBodies(second).map((body) => body.createsConversation), name).toEqual(claims);
    }
  });

  it("carries Contextual Updates queued before the Conversation was created to the new client's creating Turn", async () => {
    const first = fakeService();
    const second = fakeService();
    second.turns.push(() => sse([started("t1"), ...completed("Created")]));
    second.reads.push(() => json(record([])));
    const { result, replace } = switchable(first);
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      await result.current.sendContextualUpdate("Selected");
    });
    replace(second);
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    expect(turnBodies(second).map((body) => [body.createsConversation, body.contextualUpdates])).toEqual([[true, ["Selected"]]]);
  });

  it("drops the message of a creating Turn the new client finds was never stored", async () => {
    const first = fakeService();
    first.turns.push(() => heldStream(frames([started("t1"), ...completed("Lost")]), new Promise(() => undefined), 0));
    const second = fakeService();
    second.reads.push(() => Response.json({ error: "conversationNotFound" }, { status: 404 }));
    const { result, replace } = switchable(first);
    act(() => {
      result.current.startSession();
    });
    act(() => {
      void result.current.sendUserMessage("Hi").catch(() => undefined);
    });
    await waitFor(() => expect(first.messageIDs).toHaveLength(1));
    replace(second);
    await waitFor(() => expect(result.current.status).toBe("connected"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(result.current.messages).toEqual([]);
  });

  it("makes sends wait for the history load of the newest client", async () => {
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
    await waitFor(() => expect(first.requests.some((request) => request.method === "GET" && request.path.includes(existingID))).toBe(true));
    replace(second);
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Hi");
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(turnBodies(second)).toEqual([]);
    loaded.open();
    await act(async () => {
      await sent;
    });
    expect(turnBodies(second)).toHaveLength(1);
  });
});

describe("what a session shows", () => {
  it("follows a reopened Conversation's Turn running elsewhere as replying, then shows its stored answer", async () => {
    const service = fakeService();
    const running = "00000000-0000-4000-8000-0000000000f1";
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Elsewhere", messageID: running })], running)));
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Elsewhere", messageID: running }), entry(2, "t1", { kind: "assistantMessage", text: "Done", messageID: running })])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(result.current.isReplying).toBe(true));
    await waitFor(() => expect(result.current.messages.map((message) => message.text)).toEqual(["Elsewhere", "Done"]), { timeout: 5_000 });
    expect(result.current.isReplying).toBe(false);
  });

  it("keeps a Turn's unavailable status through the history read that reconciles it, and never ends a new session for a deletion of an old one", async () => {
    const service = fakeService();
    service.turns.push(() => Response.json({ error: "internalError" }, { status: 503 }));
    service.reads.push(() => json(record([])));
    const deleted = gate();
    service.others.push(async () => {
      await deleted.opened;
      return new Response(null, { status: 204 });
    });
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    let first = "";
    act(() => {
      first = result.current.startSession();
    });
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    expect(result.current.status).toBe("unavailable");
    await waitFor(() => expect(service.reads).toHaveLength(0));
    let deletion: Promise<unknown> = Promise.resolve();
    act(() => {
      deletion = result.current.deleteConversation(first);
    });
    service.reads.push(() => json(record([])));
    let second = "";
    act(() => {
      second = result.current.startSession({ conversationID: first });
    });
    deleted.open();
    await act(async () => {
      await deletion;
    });
    expect(result.current.getID()).toBe(second);
  });

  it("changes nothing once its client is detached, even for a send that settles afterwards", async () => {
    const service = fakeService();
    const token = gate();
    const controller = createConversationController();
    const detach = controller.attach({
      serviceURL: "http://127.0.0.1:8787",
      assistantID: "a",
      fetch: service.fetch,
      verification: "off",
      getSessionToken: async () => {
        await token.opened;
        return { token: "wst_test", expiresIn: 900 };
      },
    });
    controller.controls.startSession();
    const sent = controller.controls.sendUserMessage("Hi").catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 10));
    detach();
    const detached = controller.getSnapshot();
    token.open();
    await sent;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(controller.getSnapshot()).toBe(detached);
  });
});
