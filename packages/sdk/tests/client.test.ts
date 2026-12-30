import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAssistantClient } from "../src/client.js";
import type { AssistantClient } from "../src/client.js";
import { sealedFetch } from "./helpers/sealedFetch.js";

const getSessionToken = async () => ({ token: "wst_test", expiresIn: 900 });
const record = (entries: unknown[]) => ({ conversationID: "c", title: "t", createdAt: "x", lastMessageAt: "x", runningMessageID: null, entries });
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

function clientAnswering(answers: ((init?: RequestInit) => Response | Promise<Response>)[]) {
  const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
    const next = answers.shift();
    if (!next) {
      throw new TypeError("no more answers");
    }
    return next(init);
  });
  client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken, fetch: sealedFetch(fetcher), verification: "off" });
  const calls = () => fetcher.mock.calls.map(([url, init]) => `${init?.method} ${String(url).replace("https://embed.example", "")}`);
  return { client, calls };
}

describe("the assistant client", () => {
  it("starts without a request, lists with a cursor, opens and deletes Conversations", async () => {
    const page = { conversations: [{ conversationID: "c", title: null, createdAt: "x", lastMessageAt: "y" }], nextCursor: "next" };
    const { client, calls } = clientAnswering([() => json(page), () => json(page), () => new Response(null, { status: 204 }), () => json(record([]))]);
    expect(client.startConversation().conversationID).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await client.listConversations()).toEqual(page);
    await client.listConversations({ cursor: "a b" });
    await client.deleteConversation("c");
    expect((await client.openConversation("c").read()).entries).toEqual([]);
    expect(calls()).toEqual([
      "GET /v1/assistants/a/conversations",
      "GET /v1/assistants/a/conversations?cursor=a%20b",
      "DELETE /v1/assistants/a/conversations/c",
      "GET /v1/assistants/a/conversations/c",
    ]);
  });

  it("reports refusals, lost connections and malformed answers as failures", async () => {
    const { client } = clientAnswering([() => json({ error: "conversationNotFound" }, 404), () => json({ error: "unauthenticated" }, 401), () => json({ wrong: true }), () => new Response("not json", { status: 200 })]);
    await expect(client.deleteConversation("c")).rejects.toMatchObject({ reason: "refused", httpStatus: 404, code: "conversationNotFound" });
    await expect(client.listConversations()).rejects.toMatchObject({ reason: "unauthenticated", httpStatus: 401 });
    await expect(client.listConversations()).rejects.toMatchObject({ reason: "protocolError" });
    await expect(client.listConversations()).rejects.toMatchObject({ reason: "protocolError" });
    await expect(client.listConversations()).rejects.toMatchObject({ reason: "responseLost" });
  });
});

describe("a closed client", () => {
  it("refuses every request once the client is closed", async () => {
    const { client, calls } = clientAnswering([]);
    client.close();
    await expect(client.startConversation().sendMessage("Hi")).resolves.toMatchObject({ status: "failed", reason: "aborted", endedBy: "client" });
    await expect(client.listConversations()).rejects.toMatchObject({ reason: "aborted" });
    expect(calls()).toEqual([]);
  });
});
