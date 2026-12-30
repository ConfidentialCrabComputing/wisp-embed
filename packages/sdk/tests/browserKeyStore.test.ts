import { describe, expect, it, vi } from "vitest";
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

async function reportedKeys(store: BrowserKeyStore | undefined, reported: () => void): Promise<string[]> {
  const access = createBrowserKeyAccess(serviceURL, assistantID, store, reported);
  const keys: string[] = [];
  for (const purpose of ["sessionToken", "request"] as const) {
    const channelID = randomBytes(16);
    const headers = await access.bind(purpose)(toB64u(channelID));
    keys.push(toB64u((await verifyProof(headers[browserKeyHeader], purpose, channelID, assistantID)) ?? new Uint8Array(0)));
  }
  return keys;
}

async function keyOf(pair: CryptoKeyPair): Promise<string> {
  return toB64u(await publicKeyOf(pair));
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

  it("uses one key for the page where there is no IndexedDB, and each client reports it once", async () => {
    expect(defaultKeyStore()).toBe(defaultKeyStore());
    await expect(defaultKeyStore().read(slot)).rejects.toThrow("IndexedDB is unavailable");
    await expect(defaultKeyStore().keepFirst(slot, await generateBrowserKey())).rejects.toThrow("IndexedDB is unavailable");
    const [first, second] = [vi.fn(), vi.fn()];
    const keys = [...(await reportedKeys(undefined, first)), ...(await reportedKeys(undefined, second))];
    expect(new Set(keys).size).toBe(1);
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 1]);
  });

  it("reports once per client a key its store failed to read or to keep, and never a key it kept", async () => {
    const unread = vi.fn();
    await reportedKeys({ read: () => Promise.reject(new DOMException("busy", "UnknownError")), keepFirst: async (_slot, pair) => pair }, unread);
    const unkept = vi.fn();
    await reportedKeys({ read: async () => undefined, keepFirst: () => Promise.reject(new DOMException("full", "QuotaExceededError")) }, unkept);
    const kept = vi.fn();
    const memory = createMemoryKeyStore();
    await reportedKeys(memory, kept);
    await reportedKeys(memory, kept);
    expect([unread.mock.calls.length, unkept.mock.calls.length, kept.mock.calls.length]).toEqual([1, 1, 0]);
  });

  it("serves the visit from memory where reading IndexedDB throws, reports it, and reads it only for the default store", async () => {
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
      const reported = vi.fn();
      const headers = await fresh.createBrowserKeyAccess(serviceURL, assistantID, undefined, reported).bind("request")(toB64u(channelID));
      expect(reported).toHaveBeenCalledOnce();
      expect(await verifyProof(headers[browserKeyHeader], "request", channelID, assistantID)).toBeDefined();
      expect(denied).toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(globalThis, "indexedDB");
    }
  });

  it("reports apart from the request, so a report that throws does not fail it", async () => {
    const tasks: VoidFunction[] = [];
    vi.stubGlobal("queueMicrotask", (task: VoidFunction) => tasks.push(task));
    try {
      const failing: BrowserKeyStore = { read: () => Promise.reject(new DOMException("busy", "UnknownError")), keepFirst: async (_slot, pair) => pair };
      const throwing = vi.fn(() => {
        throw new Error("The toast is not mounted");
      });
      const keys = await reportedKeys(failing, throwing);
      expect(new Set(keys).size).toBe(1);
      expect([tasks.length, throwing.mock.calls.length]).toEqual([1, 0]);
      expect(() => tasks[0]?.()).toThrow("The toast is not mounted");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
