import { publicKeyOf } from "@usewisp/embed-protocol/browserKey";
import { toB64u } from "@usewisp/embed-protocol/channelBytes";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { createIndexedDBKeyStore, createMemoryKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import type { BrowserKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import { describe, expect, inject, it } from "vitest";
import type { WireExchange } from "./globalSetup.js";
import { markers } from "./markers.js";
import { ambientState, fromChromium, outerHeaders } from "./wire.js";

const ada = `${markers.endUser}-ada`;
const bao = `${markers.endUser}-bao`;

async function backend<T>(path: string, body: Record<string, string> = {}): Promise<T> {
  const response = await fetch(`${inject("backendURL")}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) {
    throw new Error(`${path} answered ${response.status}: ${await response.text()}`);
  }
  return (await response.json()) as T;
}

function keptPairs(store: BrowserKeyStore, pairs: CryptoKeyPair[]): BrowserKeyStore {
  return {
    read: async (slot) => {
      const pair = await store.read(slot);
      if (pair) {
        pairs.push(pair);
      }
      return pair;
    },
    keepFirst: async (slot, pair) => {
      const kept = await store.keepFirst(slot, pair);
      pairs.push(kept);
      return kept;
    },
  };
}

function signedIn(serviceURL: string, assistantID: string, endUserID: string, browserKeyStore: BrowserKeyStore, tokens: string[]): AssistantClient {
  const getSessionToken = async () => {
    const minted = await backend<SessionToken>("/keyBoundToken", { assistantID, endUserID });
    tokens.push(minted.token);
    return minted;
  };
  return createAssistantClient({ serviceURL, assistantID, verification: "off", getSessionToken, browserKey: true, browserKeyStore });
}

async function listed(client: AssistantClient): Promise<string[]> {
  return (await client.listConversations()).conversations.map((conversation) => conversation.conversationID).sort();
}

describe("a browserKey Assistant in Chromium", () => {
  it("keeps this browser's history from a fresh token of the same End User elsewhere, finds it again after a reload, and keeps two End Users of this browser apart, with nothing readable or ambient on the wire", async () => {
    ambientState();
    const { serviceURL, assistantID } = await backend<{ serviceURL: string; assistantID: string }>("/setupKeyBound", { origin: location.origin });
    const pairs: CryptoKeyPair[] = [];
    const tokens: string[] = [];
    const thisBrowser = keptPairs(createIndexedDBKeyStore(), pairs);
    const here = signedIn(serviceURL, assistantID, ada, thisBrowser, tokens);
    const elsewhere = signedIn(serviceURL, assistantID, ada, keptPairs(createMemoryKeyStore(), pairs), tokens);
    const mine = here.startConversation();
    const theirs = elsewhere.startConversation();
    expect(await Promise.all([mine.sendMessage(`${markers.message} from this browser`), theirs.sendMessage(`${markers.message} from another browser`)])).toEqual([
      { status: "completed", text: markers.reply },
      { status: "completed", text: markers.reply },
    ]);
    expect([await listed(here), await listed(elsewhere)]).toEqual([[mine.conversationID], [theirs.conversationID]]);
    await expect(elsewhere.openConversation(mine.conversationID).read()).rejects.toMatchObject({ httpStatus: 404, code: "conversationNotFound" });
    here.close();
    elsewhere.close();

    const reloaded = signedIn(serviceURL, assistantID, ada, thisBrowser, tokens);
    expect(await listed(reloaded)).toEqual([mine.conversationID]);
    expect((await reloaded.openConversation(mine.conversationID).read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage"]);
    const sharing = signedIn(serviceURL, assistantID, bao, thisBrowser, tokens);
    expect(await listed(sharing)).toEqual([]);
    reloaded.close();
    sharing.close();

    const { exchanges, secrets } = await backend<{ exchanges: WireExchange[]; secrets: string[] }>("/keyBoundRecorded");
    const browser = exchanges.filter(fromChromium);
    const node = exchanges.filter((exchange) => !fromChromium(exchange));
    expect([browser.some((exchange) => exchange.method === "OPTIONS"), browser.length > 4, node.length >= 2]).toEqual([true, true, true]);
    for (const exchange of exchanges) {
      expect(exchange.path).toMatch(/^\/v1\/(handshake|c\/[A-Za-z0-9_-]{22})$/);
      expect([exchange.requestHeaders.cookie, exchange.requestHeaders.referer, exchange.requestHeaders.authorization]).toEqual([undefined, undefined, undefined]);
      expect(Object.keys(exchange.requestHeaders).filter((name) => name.startsWith("x-wisp"))).toEqual([]);
      expect(Object.keys(exchange.responseHeaders).filter((name) => !outerHeaders.includes(name))).toEqual([]);
      expect([200, 204]).toContain(exchange.status);
    }
    expect([...new Set(browser.map((exchange) => exchange.requestHeaders.origin))]).toEqual([location.origin]);
    expect(node.map((exchange) => exchange.requestHeaders.origin).filter((origin) => origin !== undefined)).toEqual([]);
    const publicKeys = await Promise.all(pairs.map(async (pair) => toB64u(await publicKeyOf(pair))));
    expect(new Set(publicKeys).size).toBe(2);
    const wire = JSON.stringify(exchanges);
    for (const secret of [...Object.values(markers), ada, bao, ...tokens, ...secrets, ...publicKeys, assistantID, mine.conversationID, theirs.conversationID]) {
      expect(wire).not.toContain(secret);
    }
  });
});
