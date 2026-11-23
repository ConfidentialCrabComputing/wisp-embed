import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAssistantClient } from "../src/client.js";
import type { AssistantClient } from "../src/client.js";
import { channelError } from "./helpers/fakeEnclave.js";
import { sealedFetch, trustingVerifier } from "./helpers/sealedFetch.js";
import { advance } from "./helpers/realTime.js";

const getSessionToken = async () => ({ token: "wst_test", expiresIn: 900 });
const record = (entries: unknown[], openTurn: unknown = null) => ({ conversationID: "c", title: "t", createdAt: "x", lastMessageAt: "x", openTurn, entries });
let client: AssistantClient | undefined;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  client?.close();
  client = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function stored(): Response {
  return json(record([{ sequence: 2, turnID: "t1", createdAt: "x", kind: "assistantMessage", text: "Stored" }]));
}

function brokenStream(): Response {
  let pulls = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      if (pulls > 1) {
        controller.error(new Error("dropped"));
        return;
      }
      controller.enqueue(new TextEncoder().encode('id: 1\ndata: {"seq":1,"kind":"turn.started","turnID":"t1","expiresAt":"2099-01-01T00:00:00Z"}\n\n'));
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function driveTimeoutsWithFakeTimers(): void {
  vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), milliseconds);
    return controller.signal;
  });
}

function hangingRead(init?: RequestInit): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
}

function clientAnswering(answers: ((init?: RequestInit) => Response | Promise<Response>)[]) {
  const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
    const next = answers.shift();
    if (!next) {
      throw new TypeError("no more answers");
    }
    return next(init);
  });
  client = createAssistantClient({ serviceURL: "https://embed.example/", assistantID: "a", getSessionToken, fetch: sealedFetch(fetcher), verification: trustingVerifier });
  const calls = () => fetcher.mock.calls.map(([url, init]) => `${init?.method} ${String(url).replace("https://embed.example", "")}`);
  return { client, calls };
}

describe("the assistant client", () => {
  it("creates, lists with a cursor, opens and deletes Conversations", async () => {
    const page = { conversations: [{ conversationID: "c", title: null, createdAt: "x", lastMessageAt: "y" }], nextCursor: "next" };
    const { client, calls } = clientAnswering([() => json({ conversationID: "c", createdAt: "x" }, 201), () => json(page), () => json(page), () => new Response(null, { status: 204 }), () => json(record([]))]);
    expect((await client.createConversation()).conversationID).toBe("c");
    expect(await client.listConversations()).toEqual(page);
    await client.listConversations({ cursor: "a b" });
    await client.deleteConversation("c");
    expect((await client.openConversation("c").read()).entries).toEqual([]);
    expect(calls()).toEqual([
      "POST /v1/assistants/a/conversations",
      "GET /v1/assistants/a/conversations",
      "GET /v1/assistants/a/conversations?cursor=a%20b",
      "DELETE /v1/assistants/a/conversations/c",
      "GET /v1/assistants/a/conversations/c",
    ]);
  });

  it("reports refusals, lost connections and malformed answers as failures", async () => {
    const { client } = clientAnswering([() => json({ error: "conversationNotFound" }, 404), () => json({ error: "unauthenticated" }, 401), () => json({ wrong: true }, 201), () => new Response("not json", { status: 200 })]);
    await expect(client.deleteConversation("c")).rejects.toMatchObject({ reason: "refused", httpStatus: 404, code: "conversationNotFound" });
    await expect(client.listConversations()).rejects.toMatchObject({ reason: "unauthenticated", httpStatus: 401 });
    await expect(client.createConversation()).rejects.toMatchObject({ reason: "protocolError" });
    await expect(client.listConversations()).rejects.toMatchObject({ reason: "protocolError" });
    await expect(client.listConversations()).rejects.toMatchObject({ reason: "responseLost" });
  });
});

describe("recovering a Turn whose stream was lost", () => {
  it("re-reads the Conversation while the Turn is open, then resolves from its stored answer", async () => {
    const { client, calls } = clientAnswering([
      brokenStream,
      () => json(record([{ sequence: 1, turnID: "t1", createdAt: "x", kind: "endUserMessage", text: "Hi" }], { turnID: "t1", expiresAt: "2099-01-01T00:00:00Z" })),
      stored,
    ]);
    const pending = client.openConversation("c").sendMessage("Hi");
    await advance(600);
    expect(await pending).toEqual({ status: "completed", text: "Stored" });
    expect(calls()).toEqual(["POST /v1/assistants/a/conversations/c/turns", "GET /v1/assistants/a/conversations/c", "GET /v1/assistants/a/conversations/c"]);
  });

  it("resolves a stored failure, a deleted Conversation, and a Turn that let go without an outcome", async () => {
    const failed = clientAnswering([brokenStream, () => json(record([{ sequence: 2, turnID: "t1", createdAt: "x", kind: "turnFailed", reason: "modelFailed" }]))]);
    expect(await failed.client.openConversation("c").sendMessage("Hi")).toEqual({ status: "failed", reason: "modelFailed" });
    failed.client.close();
    const deleted = clientAnswering([brokenStream, () => json({ error: "conversationNotFound" }, 404)]);
    expect(await deleted.client.openConversation("c").sendMessage("Hi")).toEqual({ status: "failed", reason: "refused", httpStatus: 404, code: "conversationNotFound" });
    deleted.client.close();
    const abandoned = clientAnswering([brokenStream, () => json(record([]))]);
    expect(await abandoned.client.openConversation("c").sendMessage("Hi")).toEqual({ status: "failed", reason: "streamBroken" });
  });

  it.each([
    ["busy", { tunnel: channelError("busy", { "retry-after": "3" }) }],
    ["channelFailed", { tunnel: channelError("unknown_channel"), handshake: channelError("busy", { "retry-after": "3" }) }],
  ])("reads again after a %s read, not before its retry time, and resolves from the stored answer", async (_name, second: { tunnel: Response; handshake?: Response }) => {
    const answers = [brokenStream, stored];
    const inner = vi.fn<typeof fetch>(async () => (answers.shift() ?? (() => json({}, 500)))());
    const sealed = sealedFetch(inner);
    const sent = { tunnel: 0, handshake: 0 };
    const outer: typeof fetch = async (input, init) => {
      let route: "tunnel" | "handshake" = "tunnel";
      if (String(input).endsWith("/v1/handshake")) {
        route = "handshake";
      }
      sent[route] += 1;
      const refusal = second[route];
      if (sent[route] === 2 && refusal) {
        return refusal;
      }
      return sealed(input, init);
    };
    client = createAssistantClient({ serviceURL: "https://embed.example/", assistantID: "a", getSessionToken, fetch: outer, verification: trustingVerifier });
    const pending = client.openConversation("c").sendMessage("Hi");
    await advance(2_800);
    expect(inner).toHaveBeenCalledTimes(1);
    await advance(400);
    expect(await pending).toEqual({ status: "completed", text: "Stored" });
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it("stops waiting when the caller aborts, and never resends the message", async () => {
    const controller = new AbortController();
    const { client, calls } = clientAnswering([brokenStream, () => json(record([], { turnID: "t1", expiresAt: "2099-01-01T00:00:00Z" }))]);
    const pending = client.openConversation("c").sendMessage("Hi", { signal: controller.signal });
    await advance(100);
    controller.abort();
    expect(await pending).toEqual({ status: "failed", reason: "aborted" });
    expect(calls().filter((call) => call.startsWith("POST"))).toHaveLength(1);
  });

  it("ends a read that hangs at the lease's expiry", async () => {
    driveTimeoutsWithFakeTimers();
    vi.setSystemTime(new Date("2098-12-31T23:59:58Z"));
    const { client, calls } = clientAnswering([brokenStream, hangingRead]);
    const pending = client.openConversation("c").sendMessage("Hi");
    await advance(2_100);
    expect(await pending).toEqual({ status: "failed", reason: "streamBroken" });
    expect(calls().filter((call) => call.startsWith("GET"))).toHaveLength(1);
  });

  it("stops waiting for a fresh Session Token when the caller aborts", async () => {
    const tokens = vi.fn<() => Promise<{ token: string; expiresIn: number }>>().mockResolvedValueOnce({ token: "wst_first", expiresIn: 900 }).mockReturnValue(new Promise(() => undefined));
    const answers = [brokenStream, () => json({ error: "tokenExpired" }, 401)];
    client = createAssistantClient({ serviceURL: "https://embed.example", assistantID: "a", getSessionToken: tokens, fetch: sealedFetch(vi.fn<typeof fetch>(async () => (answers.shift() ?? brokenStream)())), verification: trustingVerifier });
    const controller = new AbortController();
    const pending = client.openConversation("c").sendMessage("Hi", { signal: controller.signal });
    await vi.waitFor(() => expect(tokens).toHaveBeenCalledTimes(2));
    controller.abort();
    expect(await pending).toEqual({ status: "failed", reason: "aborted" });
  });

  it("keeps reading while the network is down until the lease expires, and not after", async () => {
    vi.setSystemTime(new Date("2098-12-31T23:59:40Z"));
    const down = clientAnswering([brokenStream, ...Array.from({ length: 40 }, () => () => Promise.reject(new TypeError("offline")))]);
    const pending = down.client.openConversation("c").sendMessage("Hi");
    await advance(25_000);
    expect(await pending).toEqual({ status: "failed", reason: "streamBroken" });
    expect(down.calls().filter((call) => call.startsWith("GET")).length).toBeGreaterThan(10);
    down.client.close();
    const late = clientAnswering([brokenStream, () => json(record([], { turnID: "t1", expiresAt: "2099-01-01T00:00:00Z" }))]);
    vi.setSystemTime(new Date("2099-01-01T00:06:00Z"));
    const pendingLate = late.client.openConversation("c").sendMessage("Hi");
    await advance(100);
    expect(await pendingLate).toEqual({ status: "failed", reason: "streamBroken" });
    expect(late.calls()).toHaveLength(2);
  });

  it("reads the stored answer once even when the browser's clock is past the lease", async () => {
    vi.setSystemTime(new Date("2099-01-01T00:06:00Z"));
    const { client, calls } = clientAnswering([brokenStream, stored]);
    expect(await client.openConversation("c").sendMessage("Hi")).toEqual({ status: "completed", text: "Stored" });
    expect(calls().filter((call) => call.startsWith("GET"))).toHaveLength(1);
  });

  it("keeps waiting through a 5xx answer and a read that hangs past ten seconds", async () => {
    driveTimeoutsWithFakeTimers();
    const { client, calls } = clientAnswering([
      brokenStream,
      () => json({ error: "internalError" }, 503),
      hangingRead,
      stored,
    ]);
    const pending = client.openConversation("c").sendMessage("Hi");
    await advance(12_000);
    expect(await pending).toEqual({ status: "completed", text: "Stored" });
    expect(calls().filter((call) => call.startsWith("GET"))).toHaveLength(3);
  });

  it("reads again when an answer's body is cut, a 401's included, and stops at once when the client closes", async () => {
    const cutBody = (status: number) => () => new Response(new ReadableStream({ pull: (controller) => controller.error(new Error("reset")) }), { status, headers: { "content-type": "application/json" } });
    const { client } = clientAnswering([
      brokenStream,
      cutBody(401),
      () => json({ error: "tokenExpired" }, 401),
      cutBody(401),
      cutBody(200),
      stored,
    ]);
    const pending = client.openConversation("c").sendMessage("Hi");
    await advance(6_000);
    expect(await pending).toEqual({ status: "completed", text: "Stored" });
    const open = clientAnswering([brokenStream, () => json(record([], { turnID: "t1", expiresAt: "2099-01-01T00:00:00Z" }))]);
    const waiting = open.client.openConversation("c").sendMessage("Hi");
    await advance(100);
    open.client.close();
    expect(await waiting).toEqual({ status: "failed", reason: "aborted" });
  });

  it("refuses every request once the client is closed", async () => {
    const { client, calls } = clientAnswering([() => json({ conversationID: "c", createdAt: "x" }, 201)]);
    client.close();
    await expect(client.createConversation()).rejects.toMatchObject({ reason: "aborted" });
    expect(calls()).toEqual([]);
  });

  it("recovers a stream that ends inside a frame after the Turn started", async () => {
    const endsInsideFrame = () =>
      new Response('id: 1\ndata: {"seq":1,"kind":"turn.started","turnID":"t1","expiresAt":"2099-01-01T00:00:00Z"}\n\nid: 2\ndata: {"seq":2,"kind":"text.de', {
        headers: { "content-type": "text/event-stream" },
      });
    const { client } = clientAnswering([endsInsideFrame, stored]);
    expect(await client.openConversation("c").sendMessage("Hi")).toEqual({ status: "completed", text: "Stored" });
  });

  it("does not recover a connection lost before the Turn started", async () => {
    const { client, calls } = clientAnswering([() => Promise.reject(new TypeError("offline"))]);
    expect(await client.openConversation("c").sendMessage("Hi")).toEqual({ status: "failed", reason: "responseLost" });
    expect(calls()).toHaveLength(1);
  });
});
