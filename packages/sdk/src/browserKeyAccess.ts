import { browserKeyHeader, browserSessionTokenPath, generateBrowserKey, signProof } from "@usewisp/embed-protocol/browserKey";
import type { ProofPurpose } from "@usewisp/embed-protocol/browserKey";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import type { ChannelRequest } from "./channel.js";

const visitKeys = new Map<string, Promise<CryptoKeyPair>>();
const keptProofs = 8;

export type Binder = NonNullable<ChannelRequest["bind"]>;

export interface BrowserKeyAccess {
  bind: (purpose: ProofPurpose) => Binder;
  mintRequest: (signal: AbortSignal) => ChannelRequest;
}

function visitKey(serviceURL: string, assistantID: string): Promise<CryptoKeyPair> {
  const slot = `${new URL(serviceURL).origin} ${assistantID.toLowerCase()}`;
  let key = visitKeys.get(slot);
  if (!key) {
    key = generateBrowserKey();
    void key.catch(() => visitKeys.delete(slot));
    visitKeys.set(slot, key);
  }
  return key;
}

/*
 * The Browser Key of one client and how it proves itself. The key is made
 * once per page for a service and an Assistant, its private half never
 * extractable, and every client of that pair shares it. A proof is signed
 * once per channel and purpose.
 */
export function createBrowserKeyAccess(serviceURL: string, assistantID: string): BrowserKeyAccess {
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
        const signing = visitKey(serviceURL, assistantID).then((pair) => signProof(pair, purpose, channel, assistantID));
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
