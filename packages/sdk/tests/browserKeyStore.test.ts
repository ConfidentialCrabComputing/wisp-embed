import { afterEach, describe, expect, it, vi } from "vitest";
import { browserKeyHeader, generateBrowserKey, publicKeyOf, verifyProof } from "@usewisp/embed-protocol/browserKey";
import { randomBytes, toB64u } from "@usewisp/embed-protocol/channelBytes";
import { createBrowserKeyAccess } from "../src/browserKeyAccess.js";
import { createMemoryKeyStore, defaultKeyStore } from "../src/browserKeyStore.js";
import type { BrowserKeyStore } from "../src/browserKeyStore.js";

const serviceURL = "http://127.0.0.1:8787";
const assistantID = "6f1c2b9e-4a7d-4e3b-9c51-2d8e7f0a1b34";
const slot = `${serviceURL} ${assistantID}`;

async function provenKey(store: BrowserKeyStore | undefined, assistant = assistantID): Promise<string> {
  const channelID = randomBytes(16);
  const headers = await createBrowserKeyAccess(serviceURL, assistant, store).bind("request")(toB64u(channelID));
  const key = await verifyProof(headers[browserKeyHeader], "request", channelID, assistant);
  return toB64u(key ?? new Uint8Array(0));
}

async function keyOf(pair: CryptoKeyPair): Promise<string> {
  return toB64u(await publicKeyOf(pair));
}

afterEach(() => {
  vi.useRealTimers();
});

function signal(): { reached: Promise<void>; reach: () => void } {
  let reach: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  return { reached, reach };
}

describe("the Browser Key of a client", () => {
  it("is the key its store keeps, shared by the clients of that store and only by them", async () => {
    const store = createMemoryKeyStore();
    const earlier = await generateBrowserKey();
    await store.keepFirst(slot, earlier);
    expect(await provenKey(store)).toBe(await keyOf(earlier));
    expect(await provenKey(store)).toBe(await keyOf(earlier));
    expect(await provenKey(createMemoryKeyStore())).not.toBe(await keyOf(earlier));
  });

  it("is another key for another Assistant of the same store", async () => {
    const store = createMemoryKeyStore();
    expect(await provenKey(store)).not.toBe(await provenKey(store, "0d4b6a4e-8f2c-4b7a-9e1d-5c3f2a1b0e9d"));
  });

  it("is made and kept on a first visit, or taken from the tab that kept one first", async () => {
    const memory = createMemoryKeyStore();
    const first = await provenKey(memory);
    expect(await keyOf((await memory.read(slot)) ?? (await generateBrowserKey()))).toBe(first);
    const winner = await generateBrowserKey();
    const racing: BrowserKeyStore = { read: async () => undefined, keepFirst: async () => winner };
    expect(await provenKey(racing)).toBe(await keyOf(winner));
  });

  it("serves the visit from memory without writing when the store fails to read, so a stored key stays", async () => {
    const keepFirst = vi.fn(async (_slot: string, pair: CryptoKeyPair) => pair);
    const failing: BrowserKeyStore = { read: () => Promise.reject(new DOMException("busy", "UnknownError")), keepFirst };
    const visit = await provenKey(failing);
    expect(visit).toMatch(/^[A-Za-z0-9_-]{87}$/);
    expect(await provenKey(failing)).toBe(visit);
    expect(keepFirst).not.toHaveBeenCalled();
  });

  it("serves the visit with the key it made when the store fails to keep it", async () => {
    const failing: BrowserKeyStore = { read: async () => undefined, keepFirst: () => Promise.reject(new DOMException("full", "QuotaExceededError")) };
    const visit = await provenKey(failing);
    expect(await provenKey(failing)).toBe(visit);
  });

  it("keeps the first key in memory where there is no IndexedDB", async () => {
    const store = defaultKeyStore();
    const [first, second] = [await generateBrowserKey(), await generateBrowserKey()];
    expect(await store.keepFirst(slot, first)).toBe(first);
    expect(await store.keepFirst(slot, second)).toBe(first);
    expect(await store.read(slot)).toBe(first);
    expect(await store.read("another slot")).toBeUndefined();
  });

  it("serves the visit from memory when the store does not answer a read", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const asked = signal();
    const keepFirst = vi.fn(async (_slot: string, pair: CryptoKeyPair) => pair);
    const silent: BrowserKeyStore = {
      read: () => {
        asked.reach();
        return new Promise<undefined>(() => undefined);
      },
      keepFirst,
    };
    const proven = provenKey(silent);
    await asked.reached;
    await vi.advanceTimersByTimeAsync(5000);
    expect(await proven).toMatch(/^[A-Za-z0-9_-]{87}$/);
    expect(keepFirst).not.toHaveBeenCalled();
  });

  it("serves the visit with the key it made when the store does not answer a keep", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const asked = signal();
    let made: CryptoKeyPair | undefined;
    const silent: BrowserKeyStore = {
      read: async () => undefined,
      keepFirst: (_slot, pair) => {
        made = pair;
        asked.reach();
        return new Promise<CryptoKeyPair>(() => undefined);
      },
    };
    const proven = provenKey(silent);
    await asked.reached;
    await vi.advanceTimersByTimeAsync(5000);
    expect(await proven).toBe(await keyOf(made ?? (await generateBrowserKey())));
  });

  it("falls back to memory where reading IndexedDB throws, and reads it only for the default store", async () => {
    const denied = vi.fn(() => {
      throw new DOMException("access to the Indexed Database API is denied in this context", "SecurityError");
    });
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, get: denied });
    try {
      vi.resetModules();
      const fresh = await import("../src/browserKeyAccess.js");
      const channelID = randomBytes(16);
      await fresh.createBrowserKeyAccess(serviceURL, assistantID, createMemoryKeyStore()).bind("request")(toB64u(channelID));
      expect(denied).not.toHaveBeenCalled();
      const headers = await fresh.createBrowserKeyAccess(serviceURL, assistantID).bind("request")(toB64u(channelID));
      expect(await verifyProof(headers[browserKeyHeader], "request", channelID, assistantID)).toBeDefined();
      expect(denied).toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(globalThis, "indexedDB");
    }
  });
});
