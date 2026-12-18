import { afterEach, describe, expect, it, vi } from "vitest";
import { generateBrowserKey, publicKeyOf, signProof } from "@usewisp/embed-protocol/browserKey";
import { randomBytes, toB64u } from "@usewisp/embed-protocol/channelBytes";
import { createIndexedDBKeyStore } from "../../src/browserKeyStore.js";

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
    const reading = expect(silent.read(slot)).rejects.toThrow("IndexedDB did not open");
    const keeping = expect(silent.keepFirst(slot, await generateBrowserKey())).rejects.toThrow("IndexedDB did not open");
    await vi.advanceTimersByTimeAsync(5000);
    await reading;
    await keeping;
    vi.useRealTimers();
    vi.restoreAllMocks();
    expect(await createIndexedDBKeyStore().read(slot)).toBeUndefined();
  });
});
