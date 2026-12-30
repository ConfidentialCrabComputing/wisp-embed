import { afterEach, describe, expect, it, vi } from "vitest";
import { browserKeyHeader, generateBrowserKey, publicKeyOf, signProof, verifyProof } from "@usewisp/embed-protocol/browserKey";
import { randomBytes, toB64u } from "@usewisp/embed-protocol/channelBytes";
import { createBrowserKeyAccess } from "../../src/browserKeyAccess.js";
import { createIndexedDBKeyStore, defaultKeyStore } from "../../src/browserKeyStore.js";
import type { BrowserKeyStore } from "../../src/browserKeyStore.js";

const assistantID = "6f1c2b9e-4a7d-4e3b-9c51-2d8e7f0a1b34";
let counter = 0;

function nextSlot(): string {
  counter += 1;
  return `http://127.0.0.1:8787 slot-${counter}-${crypto.randomUUID()}`;
}

async function keyOf(pair: CryptoKeyPair | undefined): Promise<string | undefined> {
  if (!pair) {
    return undefined;
  }
  return toB64u(await publicKeyOf(pair));
}

function putRaw(slot: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open("wisp-embed");
    opening.onupgradeneeded = () => opening.result.createObjectStore("browserKeys");
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const transaction = opening.result.transaction("browserKeys", "readwrite");
      transaction.objectStore("browserKeys").put(value, slot);
      transaction.oncomplete = () => {
        opening.result.close();
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    };
  });
}

/*
 * Holds a readwrite transaction on the key store, as another tab could, by
 * keeping requests running on it; the transaction writes pair at slot first
 * when both are given, and commits once released.
 */
async function holdStore(slot?: string, pair?: CryptoKeyPair): Promise<() => Promise<void>> {
  const connection = await new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open("wisp-embed");
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  });
  const transaction = connection.transaction("browserKeys", "readwrite");
  const store = transaction.objectStore("browserKeys");
  if (slot && pair) {
    store.put(pair, slot);
  }
  let holding = true;
  const spin = () => {
    if (holding) {
      store.get("spin").onsuccess = spin;
    }
  };
  spin();
  const ended = new Promise<void>((resolve) => {
    transaction.oncomplete = () => {
      connection.close();
      resolve();
    };
  });
  return () => {
    holding = false;
    return ended;
  };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await Promise.resolve();
  }
}

async function provenBy(access: ReturnType<typeof createBrowserKeyAccess>, assistant: string): Promise<string | undefined> {
  const channelID = randomBytes(16);
  const headers = await access.bind("request")(toB64u(channelID));
  const key = await verifyProof(headers[browserKeyHeader], "request", channelID, assistant);
  return toB64u(key ?? new Uint8Array(0));
}

/*
 * A first visit whose keep waits behind another tab past the wait, and whose
 * abort comes too late because the keep is already committing; the other tab
 * stores other, or nothing, and then lets go.
 */
async function lateKeep(other: CryptoKeyPair | undefined): Promise<{ visit: (string | undefined)[]; made: string | undefined; stored: string | undefined; reports: number }> {
  const assistant = crypto.randomUUID();
  const slot = `http://127.0.0.1:8787 ${assistant}`;
  const real = createIndexedDBKeyStore();
  let release: () => Promise<void> = async () => undefined;
  let made: CryptoKeyPair | undefined;
  let keeping: () => void = () => undefined;
  const began = new Promise<void>((resolve) => {
    keeping = resolve;
  });
  const store: BrowserKeyStore = {
    read: async (key) => {
      const found = await real.read(key);
      release = await holdStore(slot, other);
      return found;
    },
    keepFirst: (key, pair) => {
      made = pair;
      const kept = real.keepFirst(key, pair);
      keeping();
      return kept;
    },
  };
  vi.spyOn(IDBTransaction.prototype, "abort").mockImplementation(() => {
    throw new DOMException("The transaction is committing", "InvalidStateError");
  });
  const reported = vi.fn();
  const access = createBrowserKeyAccess("http://127.0.0.1:8787", assistant, store, reported);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const first = provenBy(access, assistant);
  await began;
  await settle();
  await vi.advanceTimersByTimeAsync(5000);
  const visit = [await first];
  vi.useRealTimers();
  await release();
  visit.push(await provenBy(access, assistant));
  const stored = await keyOf(await createIndexedDBKeyStore().read(slot));
  return { visit, made: await keyOf(made), stored, reports: reported.mock.calls.length };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the IndexedDB key store", () => {
  it("keeps a non-extractable key that signs after it is read back, and refuses to export it", async () => {
    const slot = nextSlot();
    const store = createIndexedDBKeyStore();
    expect(await store.read(slot)).toBeUndefined();
    const pair = await generateBrowserKey();
    await store.keepFirst(slot, pair);
    const read = await createIndexedDBKeyStore().read(slot);
    expect(await keyOf(read)).toBe(await keyOf(pair));
    expect(read?.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("pkcs8", read?.privateKey ?? pair.privateKey)).rejects.toThrow();
    await expect(crypto.subtle.exportKey("jwk", read?.privateKey ?? pair.privateKey)).rejects.toThrow();
    expect(await signProof(read ?? pair, "request", randomBytes(16), assistantID)).toMatch(/\./);
  });

  it("converges two first tabs racing on the first key stored", async () => {
    const slot = nextSlot();
    const [one, two] = [await generateBrowserKey(), await generateBrowserKey()];
    const kept = await Promise.all([createIndexedDBKeyStore().keepFirst(slot, one), createIndexedDBKeyStore().keepFirst(slot, two)]);
    const keys = await Promise.all(kept.map(keyOf));
    expect(keys[0]).toBe(keys[1]);
    expect(await keyOf(await createIndexedDBKeyStore().read(slot))).toBe(keys[0]);
    expect(await keyOf(await createIndexedDBKeyStore().keepFirst(slot, await generateBrowserKey()))).toBe(keys[0]);
  });

  it("replaces a record that is not a usable key, and reads it as no key", async () => {
    const slot = nextSlot();
    const extractable = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const exchange = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])) as CryptoKeyPair;
    const fresh = await generateBrowserKey();
    for (const broken of ["not a key", { publicKey: 1, privateKey: 2 }, extractable, { publicKey: fresh.publicKey, privateKey: exchange.privateKey }]) {
      await putRaw(slot, broken);
      const store = createIndexedDBKeyStore();
      expect(await store.read(slot)).toBeUndefined();
      const pair = await generateBrowserKey();
      expect(await store.keepFirst(slot, pair)).toBe(pair);
      expect(await keyOf(await store.read(slot))).toBe(await keyOf(pair));
    }
  });

  it("fails to read when IndexedDB refuses to open, and opens again once it can", async () => {
    const slot = nextSlot();
    const open = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
      throw new DOMException("The storage is blocked", "SecurityError");
    });
    const store = createIndexedDBKeyStore();
    await expect(store.read(slot)).rejects.toThrow("blocked");
    expect(await store.read(slot)).toBeUndefined();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("fails to read and to keep when opening IndexedDB fails later, and opens again once it can", async () => {
    const slot = nextSlot();
    const failedOpen = () => {
      const request = { error: new DOMException("The disk is busy", "UnknownError") } as unknown as IDBOpenDBRequest;
      setTimeout(() => request.onerror?.call(request, new Event("error")));
      return request;
    };
    vi.spyOn(indexedDB, "open").mockImplementationOnce(failedOpen).mockImplementationOnce(failedOpen);
    const store = createIndexedDBKeyStore();
    await expect(store.read(slot)).rejects.toThrow("busy");
    await expect(store.keepFirst(slot, await generateBrowserKey())).rejects.toThrow("busy");
    const pair = await generateBrowserKey();
    expect(await store.keepFirst(slot, pair)).toBe(pair);
  });

  it("keeps working when the database of the origin is at a later version", async () => {
    const slot = nextSlot();
    const earlier = createIndexedDBKeyStore();
    const pair = await generateBrowserKey();
    await earlier.keepFirst(slot, pair);
    await new Promise<void>((resolve, reject) => {
      const current = indexedDB.open("wisp-embed");
      current.onerror = () => reject(current.error);
      current.onsuccess = () => {
        const version = current.result.version;
        current.result.close();
        const opening = indexedDB.open("wisp-embed", version + 1);
        opening.onupgradeneeded = () => opening.result.createObjectStore(`later-${crypto.randomUUID()}`);
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          opening.result.close();
          resolve();
        };
      };
    });
    const later = createIndexedDBKeyStore();
    expect(await keyOf(await later.read(slot))).toBe(await keyOf(pair));
    const another = nextSlot();
    const kept = await generateBrowserKey();
    expect(await later.keepFirst(another, kept)).toBe(kept);
  });

  it("adds its object store to a database of the same name that lacks it", async () => {
    await new Promise<void>((resolve, reject) => {
      const deleting = indexedDB.deleteDatabase("wisp-embed");
      deleting.onerror = () => reject(deleting.error);
      deleting.onsuccess = () => {
        const opening = indexedDB.open("wisp-embed", 3);
        opening.onupgradeneeded = () => opening.result.createObjectStore("hostData");
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          opening.result.close();
          resolve();
        };
      };
    });
    const slot = nextSlot();
    const pair = await generateBrowserKey();
    expect(await createIndexedDBKeyStore().keepFirst(slot, pair)).toBe(pair);
    expect(await keyOf(await createIndexedDBKeyStore().read(slot))).toBe(await keyOf(pair));
    const names = await new Promise<string[]>((resolve) => {
      const opening = indexedDB.open("wisp-embed");
      opening.onsuccess = () => {
        resolve(Array.from(opening.result.objectStoreNames));
        opening.result.close();
      };
    });
    expect(names).toEqual(expect.arrayContaining(["browserKeys", "hostData"]));
  });

  it("fails to read and to keep, and writes nothing, when opening IndexedDB never answers", async () => {
    const slot = nextSlot();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(indexedDB, "open").mockImplementation(() => ({}) as IDBOpenDBRequest);
    const silent = createIndexedDBKeyStore();
    const reading = expect(silent.read(slot)).rejects.toThrow("IndexedDB did not answer");
    const keeping = expect(silent.keepFirst(slot, await generateBrowserKey())).rejects.toThrow("IndexedDB did not answer");
    await vi.advanceTimersByTimeAsync(5000);
    await reading;
    await keeping;
    vi.useRealTimers();
    vi.restoreAllMocks();
    expect(await createIndexedDBKeyStore().read(slot)).toBeUndefined();
  });

  it("fails a read and a keep that a frozen transaction holds past the wait, aborts the keep and writes nothing", async () => {
    const slot = nextSlot();
    const store = createIndexedDBKeyStore();
    expect(await store.read(nextSlot())).toBeUndefined();
    const release = await holdStore();
    const pair = await generateBrowserKey();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const reading = expect(store.read(slot)).rejects.toThrow("IndexedDB did not answer");
    const keeping = expect(store.keepFirst(slot, pair)).rejects.toThrow("IndexedDB did not answer");
    await settle();
    await vi.advanceTimersByTimeAsync(5000);
    await reading;
    await keeping;
    vi.useRealTimers();
    await release();
    expect(await createIndexedDBKeyStore().read(slot)).toBeUndefined();
    expect(await store.keepFirst(slot, pair)).toBe(pair);
  });

  it("keeps the visit on its own key when a keep commits after its wait, and leaves another tab's stored key alone", async () => {
    const other = await generateBrowserKey();
    const late = await lateKeep(other);
    expect(late.visit).toEqual([late.made, late.made]);
    expect(late.stored).toBe(await keyOf(other));
    expect(late.reports).toBe(1);
  });

  it("keeps the visit on its own key when a keep commits after its wait and stores it", async () => {
    const late = await lateKeep(undefined);
    expect(late.visit).toEqual([late.made, late.made]);
    expect(late.stored).toBe(late.made);
    expect(late.reports).toBe(1);
  });

  it("begins no transaction when IndexedDB opens after the wait", async () => {
    const slot = nextSlot();
    const realOpen = indexedDB.open.bind(indexedDB);
    let answer: () => Promise<void> = async () => undefined;
    vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
      const late: { result?: IDBDatabase; onsuccess?: () => void } = {};
      answer = () =>
        new Promise((resolve) => {
          const real = realOpen("wisp-embed");
          real.onsuccess = () => {
            late.result = real.result;
            late.onsuccess?.();
            resolve();
          };
        });
      return late as unknown as IDBOpenDBRequest;
    });
    const store = createIndexedDBKeyStore();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const keeping = expect(store.keepFirst(slot, await generateBrowserKey())).rejects.toThrow("IndexedDB did not answer");
    await settle();
    await vi.advanceTimersByTimeAsync(5000);
    await keeping;
    vi.useRealTimers();
    const transaction = vi.spyOn(IDBDatabase.prototype, "transaction");
    await answer();
    await settle();
    expect(transaction).not.toHaveBeenCalled();
    transaction.mockRestore();
    expect(await createIndexedDBKeyStore().read(slot)).toBeUndefined();
  });

  it("is the IndexedDB store of the page by default", async () => {
    const slot = nextSlot();
    const pair = await generateBrowserKey();
    expect(defaultKeyStore()).toBe(defaultKeyStore());
    expect(await defaultKeyStore().keepFirst(slot, pair)).toBe(pair);
    expect(await keyOf(await createIndexedDBKeyStore().read(slot))).toBe(await keyOf(pair));
  });

  it("gives each local scope its own stored key back after a reload, A then B then A, and stores no scope in the clear", async () => {
    const assistant = crypto.randomUUID();
    const scopes = ["eip155:1:0xScopeMarkerA", "eip155:1:0xScopeMarkerB", "eip155:1:0xScopeMarkerA"];
    const keys: (string | undefined)[] = [];
    for (const scope of scopes) {
      keys.push(await provenBy(createBrowserKeyAccess("http://127.0.0.1:8787", assistant, createIndexedDBKeyStore(), undefined, scope), assistant));
    }
    const slots = await new Promise<string[]>((resolve, reject) => {
      const opening = indexedDB.open("wisp-embed");
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const reading = opening.result.transaction("browserKeys").objectStore("browserKeys").getAllKeys();
        reading.onsuccess = () => {
          opening.result.close();
          resolve(reading.result.map(String).filter((slot) => slot.includes(assistant)));
        };
      };
    });
    expect(keys[2]).toBe(keys[0]);
    expect(keys[1]).not.toBe(keys[0]);
    expect(slots).toHaveLength(2);
    expect(slots.join()).not.toMatch(/ScopeMarker/);
  });

  it("flushes a kept key to disk before the keep ends", async () => {
    const transaction = vi.spyOn(IDBDatabase.prototype, "transaction");
    const pair = await generateBrowserKey();
    expect(await createIndexedDBKeyStore().keepFirst(nextSlot(), pair)).toBe(pair);
    expect(transaction).toHaveBeenCalledWith("browserKeys", "readwrite", { durability: "strict" });
  });
});
