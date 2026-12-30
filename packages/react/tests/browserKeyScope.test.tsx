import { act, render, renderHook, waitFor } from "@testing-library/react";
import { StrictMode, useLayoutEffect } from "react";
import { renderToString } from "react-dom/server";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryKeyStore, defaultKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import type { BrowserKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import type { ToolHandler } from "@usewisp/embed-sdk/toolRound";
import { entry, json, record, started, toolCall } from "../../sdk/tests/helpers/scripted.js";
import { installFakeMicrophone } from "../../sdk/tests/helpers/fakeMicrophone.js";
import type { FakeMicrophone } from "../../sdk/tests/helpers/fakeMicrophone.js";
import { ConversationProvider } from "../src/conversationProvider.js";
import type { ConversationProviderProps } from "../src/conversationProvider.js";
import { useConversation } from "../src/useConversation.js";
import type { UseConversationValue } from "../src/useConversation.js";
import { useConversationClientTool } from "../src/useConversationClientTool.js";
import { useDictation } from "../src/useDictation.js";
import type { UseDictationValue } from "../src/useDictation.js";
import { fakeService, frames, gate, heldStream } from "./helpers.js";
import type { FakeService } from "./helpers.js";

const completed = (text: string) => [{ kind: "text.delta", text }, { kind: "turn.completed" }];
const existingID = "00000000-0000-4000-8000-00000000000c";
const roundEnd = { kind: "turn.toolResultsRequired" };
const messageID = "00000000-0000-4000-8000-0000000000aa";
const getSessionToken = async () => ({ token: "wst_test", expiresIn: 900 });
let microphone: FakeMicrophone | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  microphone?.uninstall();
  microphone = undefined;
});

function walletPage(service: FakeService, props: Partial<ConversationProviderProps>, children: ReactNode) {
  return (
    <ConversationProvider serviceURL="http://127.0.0.1:8787" assistantID="a" fetch={service.fetch} verification="off" {...props}>
      {children}
    </ConversationProvider>
  );
}

type Choice = Pick<ConversationProviderProps, "browserKeyScope" | "getSessionToken" | "browserKey" | "browserKeyStore" | "fetch">;

function scoped(service: FakeService, first: Choice, options: Partial<ConversationProviderProps> & { strict?: boolean } = {}) {
  const { strict, ...rest } = options;
  const store = createMemoryKeyStore();
  let choice = first;
  function Wrapper({ children }: { children: ReactNode }) {
    const provider = walletPage(service, { browserKeyStore: store, ...rest, ...choice }, children);
    if (strict) {
      return <StrictMode>{provider}</StrictMode>;
    }
    return provider;
  }
  const view = renderHook(() => useConversation(), { wrapper: Wrapper });
  const switchTo = (next: Choice) => {
    choice = next;
    view.rerender();
  };
  return { ...view, switchTo };
}

const shown = (value: UseConversationValue) => [value.conversationID, value.messages, value.reply, value.isReplying];

describe("a provider without getSessionToken", () => {
  it("mints with its Browser Key before the first Turn, and reports once that its storage could not keep the key", async () => {
    const service = fakeService();
    service.turns.push(() => heldStream(frames([started("t1"), ...completed("Hello")]), Promise.resolve()));
    service.reads.push(() => json(record([])));
    const reported = vi.fn();
    const { result } = renderHook(() => useConversation(), {
      wrapper: ({ children }: { children: ReactNode }) => walletPage(service, { browserKeyScope: "0xaaaa", onBrowserKeyStorageUnavailable: reported }, children),
    });
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      expect(await result.current.sendUserMessage("Hi")).toEqual({ status: "completed", text: "Hello" });
    });
    const paths = service.requests.filter((request) => request.method === "POST").map((request) => request.path.split("/").at(-1));
    expect(paths.slice(0, 2)).toEqual(["browser-session-tokens", "turns"]);
    expect(reported).toHaveBeenCalledTimes(1);
  });
});

describe("a switch of Browser Key scope", () => {
  it("clears the view and ends the open Conversation at once, and shows nothing of a reply that completes afterwards", async () => {
    const service = fakeService();
    const held = gate();
    service.turns.push(() => heldStream(frames([started("t1"), ...completed("Late")]), held.opened));
    const onMessage = vi.fn();
    const { result, switchTo } = scoped(service, { browserKeyScope: "0xaaaa" }, { onMessage });
    act(() => {
      result.current.startSession();
    });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.sendUserMessage("Hi").catch((error: unknown) => error);
    });
    await waitFor(() => expect(result.current.isReplying).toBe(true));
    switchTo({ browserKeyScope: "0xbbbb" });
    expect(shown(result.current)).toEqual([undefined, [], "", false]);
    held.open();
    await act(async () => {
      await sent;
    });
    expect(await sent).not.toEqual({ status: "completed", text: "Late" });
    expect(shown(result.current)).toEqual([undefined, [], "", false]);
    expect(onMessage.mock.calls).toEqual([[{ message: "Hi", role: "user" }]]);
  });

  it("keeps the open Conversation when the scope stays, under StrictMode and across renders", async () => {
    const service = fakeService();
    service.turns.push(() => heldStream(frames([started("t1"), ...completed("Hello")]), Promise.resolve()));
    service.reads.push(() => json(record([])));
    const { result, switchTo } = scoped(service, { browserKeyScope: "0xaaaa" }, { strict: true });
    let conversationID = "";
    act(() => {
      conversationID = result.current.startSession();
    });
    switchTo({ browserKeyScope: "0xaaaa" });
    await act(async () => {
      expect(await result.current.sendUserMessage("Hi")).toEqual({ status: "completed", text: "Hello" });
    });
    expect(result.current.conversationID).toBe(conversationID);
  });

  it("ends with an empty view after A, B and A again in a row, and never shows the history the first A was reading", async () => {
    const service = fakeService();
    const held = gate();
    let answered = false;
    service.reads.push(async () => {
      await held.opened;
      answered = true;
      return json(record([entry(1, "t1", { kind: "endUserMessage", text: "From A", messageID })]));
    });
    service.reads.push(() => json(record([entry(1, "t1", { kind: "endUserMessage", text: "A again", messageID })])));
    const { result, switchTo } = scoped(service, { browserKeyScope: "0xaaaa" });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(service.requests.some((request) => request.path.endsWith(existingID))).toBe(true));
    switchTo({ browserKeyScope: "0xbbbb" });
    switchTo({ browserKeyScope: "0xaaaa" });
    held.open();
    await waitFor(() => expect(answered).toBe(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(shown(result.current)).toEqual([undefined, [], "", false]);
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(result.current.messages.map((message) => message.role === "user" && message.text)).toEqual(["A again"]));
  });

  it("sends no Client Tool result and shows no card once the switch happened while its handler ran", async () => {
    const service = fakeService();
    const held = gate();
    service.turns.push(() => heldStream(frames([started("t1"), toolCall, roundEnd]), Promise.resolve()));
    let handled = false;
    const handler: ToolHandler = async () => {
      await held.opened;
      handled = true;
      return { balance: 2 };
    };
    let api: UseConversationValue | undefined;
    function App() {
      api = useConversation();
      useConversationClientTool("getBalance", handler);
      return null;
    }
    const store = createMemoryKeyStore();
    const page = (scope: string) => walletPage(service, { browserKeyScope: scope, browserKeyStore: store }, <App />);
    const view = render(page("0xaaaa"));
    act(() => {
      api?.startSession();
    });
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = api?.sendUserMessage("Balance?").catch((error: unknown) => error) ?? sent;
    });
    await waitFor(() => expect(api?.messages.map((message) => message.role)).toEqual(["user", "tools"]));
    view.rerender(page("0xbbbb"));
    held.open();
    await waitFor(() => expect(handled).toBe(true));
    await act(async () => {
      await sent;
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(service.requests.filter((request) => request.path.endsWith("/turns"))).toHaveLength(1);
    expect(api && shown(api)).toEqual([undefined, [], "", false]);
  });

  it("cancels the dictation under way and gives its starter no text", async () => {
    const service = fakeService();
    service.dictation = true;
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    let dictation: UseDictationValue | undefined;
    function Field() {
      dictation = useDictation();
      return null;
    }
    const store = createMemoryKeyStore();
    const page = (scope: string) => walletPage(service, { browserKeyScope: scope, browserKeyStore: store }, <Field />);
    const view = render(page("0xaaaa"));
    let started: Promise<unknown> = Promise.resolve();
    act(() => {
      started = dictation?.start() ?? started;
    });
    await waitFor(() => expect(dictation?.status).toBe("recording"));
    view.rerender(page("0xbbbb"));
    expect(await started).toBeUndefined();
    await waitFor(() => expect(dictation?.status).toBe("idle"));
    expect([dictation?.text, service.requests.filter((request) => request.path.includes("dictation"))]).toEqual(["", []]);
  });

  it("ends the open Conversation when getSessionToken replaces the Browser Key, or the Browser Key replaces it", async () => {
    const service = fakeService();
    const { result, switchTo } = scoped(service, { browserKeyScope: "0xaaaa" });
    act(() => {
      result.current.startSession();
    });
    switchTo({ getSessionToken });
    expect(result.current.conversationID).toBeUndefined();
    act(() => {
      result.current.startSession();
    });
    switchTo({});
    expect(result.current.conversationID).toBeUndefined();
  });

  it("ends the open Conversation when browserKey is added beside getSessionToken, or removed, and never mints with it", async () => {
    const service = fakeService();
    service.turns.push(() => heldStream(frames([started("t1"), ...completed("Proven")]), Promise.resolve()));
    service.reads.push(() => json(record([])));
    const { result, switchTo } = scoped(service, { getSessionToken });
    act(() => {
      result.current.startSession();
    });
    switchTo({ getSessionToken, browserKey: true });
    expect(result.current.conversationID).toBeUndefined();
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      expect(await result.current.sendUserMessage("Hi")).toEqual({ status: "completed", text: "Proven" });
    });
    expect(service.requests.some((request) => request.path.endsWith("/browser-session-tokens"))).toBe(false);
    switchTo({ getSessionToken });
    expect(result.current.conversationID).toBeUndefined();
  });

  it("never commits a view with B's wallet and A's messages", async () => {
    const service = fakeService();
    service.turns.push(() => heldStream(frames([started("t1"), ...completed("Hello")]), Promise.resolve()));
    service.reads.push(() => json(record([])));
    const commits: [string, number][] = [];
    let api: UseConversationValue | undefined;
    function ConversationView({ wallet }: { wallet: string }) {
      api = useConversation();
      const count = api.messages.length;
      useLayoutEffect(() => {
        commits.push([wallet, count]);
      });
      return null;
    }
    const store = createMemoryKeyStore();
    const page = (wallet: string) => walletPage(service, { browserKeyScope: wallet, browserKeyStore: store }, <ConversationView wallet={wallet} />);
    const view = render(page("0xaaaa"));
    act(() => {
      api?.startSession();
    });
    await act(async () => {
      await api?.sendUserMessage("Hi");
    });
    expect(commits.at(-1)).toEqual(["0xaaaa", 2]);
    view.rerender(page("0xbbbb"));
    expect(commits.filter(([wallet, count]) => wallet === "0xbbbb" && count > 0)).toEqual([]);
  });

  it("is the same End User for another spelling of the service's origin, and another one for another Assistant, without getSessionToken", async () => {
    const service = fakeService();
    let api: UseConversationValue | undefined;
    function ConversationView() {
      api = useConversation();
      return null;
    }
    const view = render(walletPage(service, { browserKeyScope: "0xaaaa" }, <ConversationView />));
    let conversationID = "";
    act(() => {
      conversationID = api?.startSession() ?? "";
    });
    view.rerender(walletPage(service, { browserKeyScope: "0xaaaa", serviceURL: "http://127.0.0.1:8787/" }, <ConversationView />));
    expect(api?.conversationID).toBe(conversationID);
    view.rerender(walletPage(service, { browserKeyScope: "0xaaaa", assistantID: "b" }, <ConversationView />));
    expect(api?.conversationID).toBeUndefined();
  });

  it("is another End User for another key store with the same scope, and the same one for another fetch", async () => {
    const service = fakeService();
    const other = fakeService();
    const store = createMemoryKeyStore();
    const { result, switchTo } = scoped(service, { browserKeyScope: "0xaaaa" });
    let conversationID = "";
    act(() => {
      conversationID = result.current.startSession();
    });
    switchTo({ browserKeyScope: "0xaaaa", fetch: other.fetch });
    expect(result.current.conversationID).toBe(conversationID);
    switchTo({ browserKeyScope: "0xaaaa", browserKeyStore: store });
    expect(result.current.conversationID).toBeUndefined();
  });

  it("keeps the client and its Turn under way with no store or the page's default store, and with any store beside getSessionToken", async () => {
    const service = fakeService();
    let api: UseConversationValue | undefined;
    function ConversationView() {
      api = useConversation();
      return null;
    }
    const sendAcross = async (before: Partial<ConversationProviderProps>, after: Partial<ConversationProviderProps>) => {
      const held = gate();
      service.turns.push(() => heldStream(frames([started("t1"), ...completed("Kept")]), held.opened));
      service.reads.push(() => json(record([])));
      const view = render(walletPage(service, before, <ConversationView />));
      act(() => {
        api?.startSession();
      });
      let sent: Promise<unknown> = Promise.resolve();
      act(() => {
        sent = api?.sendUserMessage("Hi") ?? sent;
      });
      await waitFor(() => expect(api?.isReplying).toBe(true));
      view.rerender(walletPage(service, after, <ConversationView />));
      held.open();
      await act(async () => {
        expect(await sent).toEqual({ status: "completed", text: "Kept" });
      });
      view.unmount();
    };
    await sendAcross({ browserKeyScope: "0xaaaa" }, { browserKeyScope: "0xaaaa", browserKeyStore: defaultKeyStore() });
    await sendAcross({ getSessionToken, browserKeyStore: createMemoryKeyStore() }, { getSessionToken, browserKeyStore: createMemoryKeyStore() });
  });

  it("reports only the storage failure of the current scope, not a late one of the scope it left", async () => {
    const service = fakeService();
    const held = gate();
    let reads = 0;
    let lateFailure = false;
    const failing: BrowserKeyStore = {
      read: async () => {
        reads += 1;
        if (reads === 1) {
          await held.opened;
          lateFailure = true;
        }
        throw new Error("blocked");
      },
      keepFirst: async () => {
        throw new Error("blocked");
      },
    };
    const reports: string[] = [];
    let api: UseConversationValue | undefined;
    function ConversationView() {
      api = useConversation();
      return null;
    }
    const page = (wallet: string) => walletPage(service, { browserKeyScope: wallet, browserKeyStore: failing, onBrowserKeyStorageUnavailable: () => reports.push(wallet) }, <ConversationView />);
    const view = render(page("0xaaaa"));
    await waitFor(() => expect(reads).toBe(1));
    view.rerender(page("0xbbbb"));
    await act(async () => {
      await api?.listConversations().catch(() => undefined);
    });
    held.open();
    await waitFor(() => expect(lateFailure).toBe(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(reports).toEqual(["0xbbbb"]);
  });

  it("never gives B a document that A was uploading", async () => {
    const service = fakeService();
    service.documents = true;
    const held = gate();
    service.others.push(async () => {
      await held.opened;
      return json({ documentID: "d1", name: "notes.txt", mediaType: "text/plain", bytes: 5 });
    });
    const { result, switchTo } = scoped(service, { browserKeyScope: "0xaaaa" });
    act(() => {
      result.current.startSession();
    });
    await waitFor(() => expect(result.current.capabilities?.documents).toBeDefined());
    let prepared: Promise<unknown> = Promise.resolve();
    act(() => {
      prepared = result.current.prepareDocument(new Blob(["notes"], { type: "text/plain" }), "notes.txt").catch((error: unknown) => error);
    });
    await waitFor(() => expect(service.requests.some((request) => request.method === "PUT")).toBe(true));
    switchTo({ browserKeyScope: "0xbbbb" });
    held.open();
    expect(await prepared).toBeInstanceOf(Error);
    expect(result.current.conversationID).toBeUndefined();
  });

  it("renders on the server with a service URL it cannot parse, and leaves that error to the client's effect", () => {
    expect(renderToString(walletPage(fakeService(), { serviceURL: "not a URL", browserKeyScope: "0xaaaa" }, <p>Panel</p>))).toContain("Panel");
  });

  it("refuses a scope together with getSessionToken, and an empty scope", () => {
    const service = fakeService();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const [choice, error] of [
      [{ browserKeyScope: "0xaaaa", getSessionToken }, TypeError],
      [{ browserKeyScope: "" }, RangeError],
    ] as const) {
      expect(() => scoped(service, choice)).toThrow(error);
    }
  });

  it("never gives a listing that A asked for to B", async () => {
    const service = fakeService();
    const held = gate();
    service.others.push(async () => {
      await held.opened;
      return json({ conversations: [{ conversationID: existingID, title: "From A", createdAt: "x", lastMessageAt: "x" }] });
    });
    const { result, switchTo } = scoped(service, { browserKeyScope: "0xaaaa" });
    let listed: Promise<unknown> = Promise.resolve();
    act(() => {
      listed = result.current.listConversations().catch((error: unknown) => error);
    });
    await waitFor(() => expect(service.requests.some((request) => request.method === "GET" && request.path.endsWith("/conversations"))).toBe(true));
    switchTo({ browserKeyScope: "0xbbbb" });
    held.open();
    expect(await listed).toBeInstanceOf(Error);
  });
});
