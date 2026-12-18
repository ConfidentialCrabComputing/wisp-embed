import { randomBytes } from "@usewisp/embed-protocol/channelBytes";
import { generateChannelKeyPair } from "@usewisp/embed-protocol/channelKeys";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { handshakeBody } from "@usewisp/embed-sdk/channelHandshake";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import { describe, expect, inject, it } from "vitest";
import type { WireExchange } from "./globalSetup.js";
import { markers } from "./markers.js";

const outerHeaders = ["access-control-allow-origin", "access-control-expose-headers", "access-control-allow-methods", "access-control-allow-headers", "access-control-max-age", "cache-control", "content-type", "content-length", "date", "connection", "keep-alive", "transfer-encoding"];

async function backend<T>(path: string, body: Record<string, string> = {}): Promise<T> {
  const response = await fetch(`${inject("backendURL")}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) {
    throw new Error(`${path} answered ${response.status}: ${await response.text()}`);
  }
  return (await response.json()) as T;
}

async function recordedSince(start: number): Promise<{ exchanges: WireExchange[]; secrets: string[] }> {
  const recorded = await backend<{ exchanges: WireExchange[]; secrets: string[] }>("/recorded");
  return { exchanges: recorded.exchanges.slice(start), secrets: recorded.secrets };
}

async function recordedCount(): Promise<number> {
  return (await backend<{ exchanges: WireExchange[] }>("/recorded")).exchanges.length;
}

function fromChromium(exchange: WireExchange): boolean {
  return String(exchange.requestHeaders["user-agent"]).includes("Chrome");
}

function ambientState(): void {
  document.cookie = `wispSession=${markers.cookie}; path=/`;
  const policy = document.createElement("meta");
  policy.name = "referrer";
  policy.content = "unsafe-url";
  document.head.append(policy);
}

function sessionTokens(assistantID: string, tokens: string[] = []): () => Promise<SessionToken> {
  return async () => {
    const minted = await backend<SessionToken>("/token", { assistantID });
    tokens.push(minted.token);
    return minted;
  };
}

describe("the SDK in Chromium", () => {
  it("runs a Turn, reads and deletes the Conversation through the channel, with nothing readable or ambient on the wire", async () => {
    ambientState();
    const start = await recordedCount();
    const { serviceURL, assistantID } = await backend<{ serviceURL: string; assistantID: string }>("/setup", { origin: location.origin });
    const tokens: string[] = [];
    const client = createAssistantClient({ serviceURL, assistantID, getSessionToken: sessionTokens(assistantID, tokens), verification: "off" });
    const conversation = client.startConversation();
    expect(await conversation.sendMessage(`${markers.message} hello`)).toEqual({ status: "completed", text: markers.reply });
    expect((await conversation.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage"]);
    await client.deleteConversation(conversation.conversationID);
    client.close();

    const { exchanges, secrets } = await recordedSince(start);
    const browser = exchanges.filter(fromChromium);
    const node = exchanges.filter((exchange) => !fromChromium(exchange));
    expect([browser.some((exchange) => exchange.method === "OPTIONS"), browser.length > 4, node.length >= 2]).toEqual([true, true, true]);
    for (const exchange of exchanges) {
      expect(exchange.path).toMatch(/^\/v1\/(handshake|c\/[A-Za-z0-9_-]{22})$/);
      expect([exchange.requestHeaders.cookie, exchange.requestHeaders.referer, exchange.requestHeaders.authorization]).toEqual([undefined, undefined, undefined]);
      expect(Object.keys(exchange.responseHeaders).filter((name) => !outerHeaders.includes(name))).toEqual([]);
      expect([200, 204]).toContain(exchange.status);
    }
    expect([...new Set(browser.map((exchange) => exchange.requestHeaders.origin))]).toEqual([location.origin]);
    expect(node.map((exchange) => exchange.requestHeaders.origin).filter((origin) => origin !== undefined)).toEqual([]);
    const wire = JSON.stringify(exchanges);
    for (const secret of [...Object.values(markers), ...tokens, ...secrets, assistantID, conversation.conversationID]) {
      expect(wire).not.toContain(secret);
    }
  });

  it("runs a Turn from a page with only the service URL and the Assistant ID, through one handshake, with nothing readable on the wire", async () => {
    const start = await recordedCount();
    const { serviceURL, assistantID } = await backend<{ serviceURL: string; assistantID: string }>("/setupPublic", { origin: location.origin });
    const client = createAssistantClient({ serviceURL, assistantID, verification: "off" });
    const conversation = client.startConversation();
    expect(await conversation.sendMessage(`${markers.message} hello`)).toEqual({ status: "completed", text: markers.reply });
    expect((await client.listConversations()).conversations.map((listed) => listed.conversationID)).toEqual([conversation.conversationID]);
    client.close();
    const { exchanges } = await recordedSince(start);
    const browser = exchanges.filter(fromChromium);
    expect(browser.filter((exchange) => exchange.path === "/v1/handshake" && exchange.method === "POST")).toHaveLength(1);
    expect([...new Set(browser.map((exchange) => exchange.requestHeaders.origin))]).toEqual([location.origin]);
    const wire = JSON.stringify(exchanges);
    for (const secret of [markers.message, markers.reply, markers.prompt, assistantID, conversation.conversationID, "x-wisp-browser-key", "wst_"]) {
      expect(wire).not.toContain(secret);
    }
  });

  it("sends no cookie and no Referer to a service on the page's own origin, where a plain fetch sends both", async () => {
    ambientState();
    const start = await recordedCount();
    const { assistantID } = await backend<{ assistantID: string }>("/setup", { origin: location.origin });
    const client = createAssistantClient({ serviceURL: location.origin, assistantID, getSessionToken: sessionTokens(assistantID), verification: "off" });
    const conversation = client.startConversation();
    expect(await conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
    expect((await conversation.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage"]);
    client.close();
    await (await fetch(`${location.origin}/v1/handshake`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).text();
    const { exchanges } = await recordedSince(start);
    const sameOrigin = exchanges.filter((exchange) => exchange.requestHeaders.host === location.host);
    const plain = sameOrigin.filter((exchange) => exchange.requestBody === "{}");
    const sealed = sameOrigin.filter((exchange) => exchange.requestBody !== "{}");
    expect(plain.map((exchange) => [String(exchange.requestHeaders.cookie).includes(markers.cookie), exchange.requestHeaders.referer !== undefined])).toEqual([[true, true]]);
    expect(sealed.length).toBeGreaterThan(1);
    expect(sealed.map((exchange) => [exchange.requestHeaders.cookie, exchange.requestHeaders.referer])).toEqual(sealed.map(() => [undefined, undefined]));
  });

  it("reads a cross-origin busy handshake as channelFailed with its retry time, and makes no handshake before that time", async () => {
    const serviceURL = inject("busyServiceURL");
    let busy: Response | undefined;
    for (let attempt = 0; attempt < 5 && busy === undefined; attempt += 1) {
      const pair = await generateChannelKeyPair();
      const answer = await fetch(`${serviceURL}/v1/handshake`, { method: "POST", headers: { "content-type": "application/json" }, body: handshakeBody(randomBytes(32), pair.publicKey) });
      if (answer.status === 429) {
        busy = answer;
      } else {
        await answer.text();
      }
    }
    expect([busy?.headers.get("retry-after"), await busy?.json()]).toEqual([expect.stringMatching(/^\d+$/), { error: "busy" }]);
    const sent: string[] = [];
    const counting: typeof fetch = (input, init) => {
      sent.push(new URL(String(input)).pathname);
      return fetch(input, init);
    };
    const unused = "00000000-0000-4000-8000-000000000000";
    const client = createAssistantClient({ serviceURL, assistantID: unused, getSessionToken: async () => ({ token: "wst_unused", expiresIn: 900 }), fetch: counting, verification: "off" });
    const conversation = client.openConversation(unused);
    const before = Date.now();
    const first = await conversation.sendMessage("Hi");
    expect(first).toMatchObject({ status: "failed", reason: "channelFailed", retryAt: expect.any(String) });
    const wait = Date.parse((first as { retryAt: string }).retryAt) - before;
    expect([wait >= 59_000, wait <= 61_000]).toEqual([true, true]);
    expect(await conversation.sendMessage("Again")).toEqual(first);
    expect(sent).toEqual(["/v1/handshake"]);
    client.close();
  });

  it("cancels a reply 5 s after Chromium abandons its stream, on an Assistant that cancels on disconnect", async () => {
    const { serviceURL, assistantID } = await backend<{ serviceURL: string; assistantID: string }>("/setupCancelling", { origin: location.origin });
    const getSessionToken = () => backend<SessionToken>("/stallingToken", { assistantID });
    const leaving = createAssistantClient({ serviceURL, assistantID, getSessionToken, verification: "off" });
    const conversation = leaving.startConversation();
    let streamed: () => void = () => undefined;
    const partial = new Promise<void>((resolve) => {
      streamed = resolve;
    });
    const sent = conversation.sendMessage(`${markers.message} stop later`, {
      onEvent: (event) => {
        if (event.kind === "text.delta") {
          streamed();
        }
      },
    });
    await partial;
    leaving.close();
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted" });
    await new Promise((resolve) => setTimeout(resolve, 7_000));
    const reading = createAssistantClient({ serviceURL, assistantID, getSessionToken, verification: "off" });
    const record = await reading.openConversation(conversation.conversationID).read();
    reading.close();
    expect(record.runningMessageID).toBeNull();
    expect(record.entries.at(-1)).toMatchObject({ kind: "turnFailed", reason: "cancelled", partialText: markers.partial });
  });
});
