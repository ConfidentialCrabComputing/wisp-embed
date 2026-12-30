import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { createAssistantClient } from "../src/client.js";
import { createTokenKeeper } from "../src/sessionTokens.js";
import { RequestFailed } from "../src/transport.js";
import type { AssistantClient } from "../src/client.js";
import { sealedFetch } from "./helpers/sealedFetch.js";
import { advance } from "./helpers/realTime.js";
import { entry, json, record, storedCall } from "./helpers/scripted.js";

const minute = 60 * 1000;
let client: AssistantClient | undefined;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-17T12:00:00Z") });
});

afterEach(() => {
  client?.close();
  client = undefined;
  vi.useRealTimers();
});

function completed(): Response {
  return new Response('id: 1\ndata: {"seq":1,"kind":"turn.started","turnID":"t"}\n\nid: 2\ndata: {"seq":2,"kind":"turn.completed"}\n\n', {
    headers: { "content-type": "text/event-stream" },
  });
}

function expired(): Response {
  return new Response(JSON.stringify({ error: "tokenExpired" }), { status: 401, headers: { "content-type": "application/json" } });
}

function setUp(answers: (() => Response)[] = []) {
  let minted = 0;
  const getSessionToken = vi.fn(async () => {
    minted += 1;
    return { token: `wst_${minted}`, expiresIn: 900 };
  });
  const fetcher = vi.fn<typeof fetch>(async () => (answers.shift() ?? completed)());
  client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken, fetch: sealedFetch(fetcher), verification: "off" });
  const conversation = client.openConversation("c");
  const sentWith = () => fetcher.mock.calls.map(([, init]) => (init?.headers as Record<string, string>).authorization);
  return { getSessionToken, fetcher, sentWith, conversation, client };
}

describe("Session Tokens in the SDK", () => {
  it("asks for a token before the first Turn, not before", async () => {
    const { getSessionToken, sentWith, conversation } = setUp();
    expect(getSessionToken).not.toHaveBeenCalled();
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "completed", text: "" });
    expect(sentWith()).toEqual(["Bearer wst_1"]);
  });

  it("renews two minutes before expiry, counted from when the token arrived", async () => {
    const { getSessionToken, sentWith, conversation } = setUp();
    await conversation.sendMessage("Hi");
    await advance(13 * minute - 1);
    expect(getSessionToken).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(getSessionToken).toHaveBeenCalledTimes(2);
    await conversation.sendMessage("Again");
    expect(sentWith()).toEqual(["Bearer wst_1", "Bearer wst_2"]);
  });

  it("refreshes before a request when a throttled timer never fired", async () => {
    const { getSessionToken, sentWith, conversation } = setUp();
    await conversation.sendMessage("Hi");
    vi.setSystemTime(new Date(Date.now() + 14 * minute));
    await conversation.sendMessage("After a background tab");
    expect(getSessionToken).toHaveBeenCalledTimes(2);
    expect(sentWith()).toEqual(["Bearer wst_1", "Bearer wst_2"]);
  });

  it("recovers one tokenExpired answer with a fresh token, but not a second", async () => {
    const once = setUp([expired]);
    expect(await once.conversation.sendMessage("Hi")).toEqual({ status: "completed", text: "" });
    expect(once.sentWith()).toEqual(["Bearer wst_1", "Bearer wst_2"]);
    once.client.close();
    const twice = setUp([expired, expired]);
    expect(await twice.conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "unauthenticated", endedBy: "service", httpStatus: 401, code: "tokenExpired" });
    expect(twice.sentWith()).toEqual(["Bearer wst_1", "Bearer wst_2"]);
  });

  it("shares one refresh between concurrent Turns that were told the token expired", async () => {
    const { getSessionToken, fetcher, sentWith, conversation, client: shared } = setUp();
    fetcher.mockImplementation(async (_url, init) => {
      if ((init?.headers as Record<string, string>).authorization === "Bearer wst_1") {
        return expired();
      }
      return completed();
    });
    const outcomes = await Promise.all([conversation.sendMessage("a"), shared.openConversation("d").sendMessage("b")]);
    expect(outcomes).toEqual([{ status: "completed", text: "" }, { status: "completed", text: "" }]);
    expect(getSessionToken).toHaveBeenCalledTimes(2);
    expect(sentWith().sort()).toEqual(["Bearer wst_1", "Bearer wst_1", "Bearer wst_2", "Bearer wst_2"]);
  });

  it("reports unauthenticated when no usable token can be obtained", async () => {
    const failing = [
      async () => {
        throw new Error("backend down");
      },
      async () => {
        throw undefined;
      },
      async () => ({ token: "wst_x" }),
      async () => ({ token: "wst_x", expiresIn: 60 }),
      async () => ({ token: "wst_x", expiresIn: 2 ** 31 }),
      async () => ({ token: `wek_${"k".repeat(22)}_${"s".repeat(43)}`, expiresIn: 900 }),
      async () => ({ token: `wst_${"A".repeat(20_000)}`, expiresIn: 900 }),
    ];
    for (const getSessionToken of failing) {
      const fetcher = vi.fn<typeof fetch>();
      const refused = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken: getSessionToken as () => Promise<SessionToken>, fetch: sealedFetch(fetcher), verification: "off" });
      expect(await refused.openConversation("c").sendMessage("Hi")).toEqual({ status: "failed", reason: "unauthenticated", endedBy: "client", cause: expect.any(Error) });
      expect(fetcher).not.toHaveBeenCalled();
      refused.close();
    }
  });

  it("gives the error of the last call to getSessionToken as the cause of the failed outcome and of the refused request", async () => {
    const quota = new Error("The backend answered HTTP 429");
    const outage = new Error("The backend answered HTTP 503");
    const getSessionToken = vi
      .fn<() => Promise<SessionToken>>()
      .mockRejectedValueOnce(quota)
      .mockRejectedValueOnce(outage)
      .mockResolvedValueOnce({ token: "wst_short", expiresIn: 60 })
      .mockResolvedValueOnce({ token: "wst_ok", expiresIn: 900 });
    client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken, fetch: sealedFetch(vi.fn<typeof fetch>(async () => completed())), verification: "off" });
    const conversation = client.openConversation("c");
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "unauthenticated", endedBy: "client", cause: quota });
    await expect(client.listConversations()).rejects.toMatchObject({ reason: "unauthenticated", cause: outage });
    expect(new RequestFailed("refused", 409, "turnInProgress")).not.toHaveProperty("cause");
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "unauthenticated", endedBy: "client", cause: new Error("The Session Token expires in 60 s, and the SDK needs more than 120 s") });
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "completed", text: "" });
  });

  it("gives the cause when the renewal after a tokenExpired answer fails", async () => {
    const quota = new Error("The backend answered HTTP 429");
    const getSessionToken = vi.fn<() => Promise<SessionToken>>().mockResolvedValueOnce({ token: "wst_1", expiresIn: 900 }).mockRejectedValueOnce(quota);
    client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken, fetch: sealedFetch(vi.fn<typeof fetch>(async () => expired())), verification: "off" });
    await expect(client.listConversations()).rejects.toMatchObject({ reason: "unauthenticated", cause: quota });
  });

  it("gives the cause when read() closes a stale round and the renewal after a tokenExpired answer fails", async () => {
    const quota = new Error("The backend answered HTTP 429");
    const staleRound = record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" }), entry(2, "t1", { kind: "toolCalls", text: "", outstanding: true, calls: [storedCall] })]);
    const getSessionToken = vi.fn<() => Promise<SessionToken>>().mockResolvedValueOnce({ token: "wst_1", expiresIn: 900 }).mockRejectedValue(quota);
    const answers = [() => json(staleRound), () => json(staleRound), expired];
    client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken, fetch: sealedFetch(vi.fn<typeof fetch>(async () => (answers.shift() ?? expired)())), verification: "off" });
    const failure = await client.openConversation("c").read().catch((error: unknown) => error);
    expect(failure).toMatchObject({ reason: "unauthenticated" });
    expect(failure).toHaveProperty("cause", quota);
  });

  it.each([
    ["fails with its own error", () => Promise.reject(new Error("HTTP 503")), "rejected"],
    ["succeeds", async () => ({ token: "wst_valid", expiresIn: 900 }), "fulfilled"],
  ] as const)("keeps the Turn's own cause when another Conversation's renewal %s in between", async (_name, second, deletionStatus) => {
    const quota = new Error("HTTP 429");
    const getSessionToken = vi.fn<() => Promise<SessionToken>>().mockRejectedValueOnce(quota).mockImplementationOnce(second);
    client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken, fetch: sealedFetch(async () => new Response(null, { status: 204 })), verification: "off" });
    const [turn, deletion] = await Promise.allSettled([client.openConversation("a").sendMessage("Hi"), client.deleteConversation(client.openConversation("b").conversationID)]);
    expect(getSessionToken).toHaveBeenCalledTimes(2);
    expect(deletion.status).toBe(deletionStatus);
    expect(turn).toEqual({ status: "fulfilled", value: { status: "failed", reason: "unauthenticated", endedBy: "client", cause: quota } });
  });

  it("gives the schema error as the cause when getSessionToken returns something else than a token", async () => {
    client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken: async () => ({ token: "wst_x" }) as SessionToken, fetch: sealedFetch(vi.fn<typeof fetch>()), verification: "off" });
    const outcome = await client.openConversation("c").sendMessage("Hi");
    expect(outcome).toMatchObject({ status: "failed", reason: "unauthenticated", endedBy: "client", cause: expect.objectContaining({ name: "ZodError" }) });
  });

  it("asks again after a callback that threw synchronously", async () => {
    const getSessionToken = vi
      .fn<() => Promise<SessionToken>>()
      .mockImplementationOnce(() => {
        throw new Error("not ready");
      })
      .mockResolvedValue({ token: "wst_ok", expiresIn: 900 });
    client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken, fetch: sealedFetch(vi.fn<typeof fetch>(async () => completed())), verification: "off" });
    const conversation = client.openConversation("c");
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "unauthenticated", endedBy: "client", cause: new Error("not ready") });
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "completed", text: "" });
    expect(getSessionToken).toHaveBeenCalledTimes(2);
  });

  it("reports an unauthenticated answer that is not an expiry, without retrying", async () => {
    const { getSessionToken, conversation } = setUp([() => new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401 })]);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "unauthenticated", endedBy: "service", httpStatus: 401, code: "unauthenticated" });
    expect(getSessionToken).toHaveBeenCalledTimes(1);
  });

  it("settles a request still waiting for its token when closed, and stops renewing", async () => {
    let release: (value: SessionToken) => void = () => undefined;
    const getSessionToken = vi.fn(() => new Promise<SessionToken>((resolve) => (release = resolve)));
    client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken, fetch: sealedFetch(vi.fn<typeof fetch>(async () => completed())), verification: "off" });
    const pending = client.openConversation("c").sendMessage("Hi");
    client.close();
    release({ token: "wst_late", expiresIn: 900 });
    expect(await pending).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    await advance(30 * minute);
    expect(getSessionToken).toHaveBeenCalledTimes(1);
  });

  it("count a generation for each token received, none for a failed renewal", async () => {
    const getSessionToken = vi
      .fn<() => Promise<SessionToken>>()
      .mockResolvedValueOnce({ token: "wst_1", expiresIn: 900 })
      .mockRejectedValueOnce(new Error("backend down"))
      .mockResolvedValueOnce({ token: "wst_2", expiresIn: 900 });
    const keeper = createTokenKeeper(getSessionToken);
    expect([await keeper.usable(), keeper.generation()]).toEqual(["wst_1", 1]);
    await advance(13 * minute);
    expect([getSessionToken.mock.calls.length, keeper.generation()]).toEqual([2, 1]);
    expect([await keeper.usable(), keeper.generation()]).toEqual(["wst_2", 2]);
    keeper.close();
  });

  it("keep a token whose renewal is refused until ten seconds before its expiry, then give the cause", async () => {
    const refused = new Error("publicAccessOff");
    const getSessionToken = vi
      .fn<() => Promise<SessionToken>>()
      .mockResolvedValueOnce({ token: "wst_1", expiresIn: 900 })
      .mockRejectedValue(refused);
    const keeper = createTokenKeeper(getSessionToken, "whenUsed");
    expect(await keeper.usable()).toBe("wst_1");
    vi.setSystemTime(Date.now() + 14 * minute);
    expect(await keeper.usable()).toBe("wst_1");
    vi.setSystemTime(Date.now() + 50 * 1000);
    expect(await keeper.usable()).toEqual({ cause: refused });
    expect([getSessionToken.mock.calls.length, keeper.generation()]).toEqual([3, 1]);
    keeper.close();
  });

  it("wait 30 seconds before the next renewal of a kept token, and never past ten seconds before its expiry", async () => {
    const getSessionToken = vi
      .fn<() => Promise<SessionToken>>()
      .mockResolvedValueOnce({ token: "wst_1", expiresIn: 900 })
      .mockRejectedValue(new Error("publicAccessOff"));
    const keeper = createTokenKeeper(getSessionToken, "whenUsed");
    expect(await keeper.usable()).toBe("wst_1");
    vi.setSystemTime(Date.now() + 14 * minute);
    expect([await keeper.usable(), await keeper.usable()]).toEqual(["wst_1", "wst_1"]);
    vi.setSystemTime(Date.now() + 29 * 1000);
    expect([await keeper.usable(), getSessionToken.mock.calls.length]).toEqual(["wst_1", 2]);
    vi.setSystemTime(Date.now() + 1000);
    expect([await keeper.usable(), getSessionToken.mock.calls.length]).toEqual(["wst_1", 3]);
    vi.setSystemTime(Date.now() + 19 * 1000);
    expect([await keeper.usable(), getSessionToken.mock.calls.length]).toEqual(["wst_1", 3]);
    vi.setSystemTime(Date.now() + 1000);
    expect(await keeper.usable()).toMatchObject({ cause: expect.any(Error) });
    expect(getSessionToken).toHaveBeenCalledTimes(4);
    keeper.close();
  });

  it("keep it as well when the renewal returns a token that expires too soon and sooner, but only with the renewal whenUsed", async () => {
    const tokens = () => vi
      .fn<() => Promise<SessionToken>>()
      .mockResolvedValueOnce({ token: "wst_1", expiresIn: 900 })
      .mockResolvedValue({ token: "wst_short", expiresIn: 30 });
    const browser = createTokenKeeper(tokens(), "whenUsed");
    const backend = createTokenKeeper(tokens());
    expect([await browser.usable(), await backend.usable()]).toEqual(["wst_1", "wst_1"]);
    vi.setSystemTime(Date.now() + 14 * minute);
    expect(await browser.usable()).toBe("wst_1");
    expect(await backend.usable()).toMatchObject({ cause: expect.any(Error) });
    browser.close();
    backend.close();
  });

  it("take a token too short to renew when it expires later than the kept one, and count its generation", async () => {
    const getSessionToken = vi
      .fn<() => Promise<SessionToken>>()
      .mockResolvedValueOnce({ token: "wst_1", expiresIn: 900 })
      .mockResolvedValueOnce({ token: "wst_sooner", expiresIn: 40 })
      .mockResolvedValueOnce({ token: "wst_later", expiresIn: 100 });
    const keeper = createTokenKeeper(getSessionToken, "whenUsed");
    expect(await keeper.usable()).toBe("wst_1");
    vi.setSystemTime(Date.now() + 14 * minute);
    expect([await keeper.usable(), keeper.generation()]).toEqual(["wst_1", 1]);
    vi.setSystemTime(Date.now() + 30 * 1000);
    expect([await keeper.usable(), keeper.generation()]).toEqual(["wst_later", 2]);
    keeper.close();
  });

  it("ask for no token once closed, not even after a tokenExpired answer", async () => {
    const getSessionToken = vi.fn(async () => ({ token: "wst_1", expiresIn: 900 }));
    const keeper = createTokenKeeper(getSessionToken);
    expect(await keeper.usable()).toBe("wst_1");
    keeper.close();
    expect(await keeper.afterExpired("wst_1")).toBeUndefined();
    expect(await keeper.usable()).toBeUndefined();
    expect([getSessionToken.mock.calls.length, keeper.generation()]).toEqual([1, 1]);
  });
});
