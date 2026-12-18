import { browserKeyHeader, browserSessionTokenPath, generateBrowserKey, signProof } from "@usewisp/embed-protocol/browserKey";
import type { ProofPurpose } from "@usewisp/embed-protocol/browserKey";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import { defaultKeyStore } from "./browserKeyStore.js";
import type { BrowserKeyStore } from "./browserKeyStore.js";
import type { ChannelRequest } from "./channel.js";

const visitKeys = new WeakMap<BrowserKeyStore, Map<string, Promise<CryptoKeyPair>>>();
const keptProofs = 8;
const storeWaitMs = 5000;
let pageStore: BrowserKeyStore | undefined;

export type Binder = NonNullable<ChannelRequest["bind"]>;

export interface BrowserKeyAccess {
  bind: (purpose: ProofPurpose) => Binder;
  mintRequest: (signal: AbortSignal) => ChannelRequest;
}

function pageKeyStore(): BrowserKeyStore {
  pageStore ??= defaultKeyStore();
  return pageStore;
}

function withinWait<T>(work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The key store did not answer")), storeWaitMs);
    void work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/*
 * The Browser Key for a slot. A stored key is used as it is. When the store
 * has none, a new key is made and kept unless another tab kept one first,
 * whose key is then used. When the store fails, blocked or broken for now, a
 * new key serves this visit only and is never written, so a key stored
 * earlier stays for the next visit. A read with no answer within
 * storeWaitMs counts as failed, since opening IndexedDB can wait for ever.
 */
async function storedKey(store: BrowserKeyStore, slot: string): Promise<CryptoKeyPair> {
  let stored: CryptoKeyPair | undefined;
  try {
    stored = await withinWait(store.read(slot));
  } catch {
    return generateBrowserKey();
  }
  if (stored) {
    return stored;
  }
  const made = await generateBrowserKey();
  try {
    return await store.keepFirst(slot, made);
  } catch {
    return made;
  }
}

function visitKey(store: BrowserKeyStore, serviceURL: string, assistantID: string): Promise<CryptoKeyPair> {
  const slot = `${new URL(serviceURL).origin} ${assistantID.toLowerCase()}`;
  const keys = visitKeys.get(store) ?? new Map<string, Promise<CryptoKeyPair>>();
  visitKeys.set(store, keys);
  const cached = keys.get(slot);
  if (cached) {
    return cached;
  }
  const made = storedKey(store, slot);
  void made.catch(() => keys.delete(slot));
  keys.set(slot, made);
  return made;
}

/*
 * The Browser Key of one client and how it proves itself. The key is kept in
 * the store, IndexedDB by default, for the page's origin, a service and an
 * Assistant, its private half never extractable, and every client of that
 * slot and store shares it. A proof is signed once per channel and purpose.
 */
export function createBrowserKeyAccess(serviceURL: string, assistantID: string, store?: BrowserKeyStore): BrowserKeyAccess {
  const keyStore = store ?? pageKeyStore();
  const proofs = new Map<string, Promise<string>>();
  const bind = (purpose: ProofPurpose): Binder => {
    return async (channelID) => {
      const slot = `${purpose} ${channelID}`;
      let proof = proofs.get(slot);
      if (!proof) {
        if (proofs.size >= keptProofs) {
          proofs.clear();
        }
        const channel = fromB64u(channelID);
        if (!channel) {
          throw new Error("The channel ID is not base64url");
        }
        const signing = visitKey(keyStore, serviceURL, assistantID).then((pair) => signProof(pair, purpose, channel, assistantID));
        void signing.catch(() => {
          if (proofs.get(slot) === signing) {
            proofs.delete(slot);
          }
        });
        proofs.set(slot, signing);
        proof = signing;
      }
      return { [browserKeyHeader]: await proof };
    };
  };
  return {
    bind,
    mintRequest: (signal) => ({ method: "POST", path: browserSessionTokenPath(assistantID), headers: { accept: "application/json", "content-type": "application/json" }, body: "{}", signal, bind: bind("sessionToken") }),
  };
}
