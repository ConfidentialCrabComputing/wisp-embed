import { createHash } from "node:crypto";
import type { Outcome } from "./log.js";

export interface MintRefusal {
  status: 403 | 404 | 409;
  outcome: Outcome;
}

export interface MintRefusals {
  find: (assistantID: string, origin: string | undefined) => MintRefusal | undefined;
  remember: (assistantID: string, refusal: MintRefusal, origin?: string) => void;
  forget: (assistantID: string) => void;
}

const trackedRefusals = 10_000;
const refusalLifetimeMs = 60_000;

function originKey(assistantID: string, origin: string): string {
  return `${assistantID} ${createHash("sha256").update(origin).digest("base64url")}`;
}

/*
 * The public mint's refusals of the last minute, per Assistant, or per
 * Assistant and origin when the origin was refused; at most 10,000, the
 * oldest dropped first. A change to an Assistant forgets its refusals.
 */
export function createMintRefusals(limit = trackedRefusals, now: () => number = () => performance.now()): MintRefusals {
  const entries = new Map<string, { assistantID: string; refusal: MintRefusal; setAt: number }>();
  const get = (key: string) => {
    const entry = entries.get(key);
    if (entry === undefined) {
      return undefined;
    }
    if (now() - entry.setAt < refusalLifetimeMs) {
      return entry.refusal;
    }
    entries.delete(key);
    return undefined;
  };
  return {
    find: (assistantID, origin) => {
      const refusal = get(assistantID);
      if (refusal || origin === undefined) {
        return refusal;
      }
      return get(originKey(assistantID, origin));
    },
    remember: (assistantID, refusal, origin) => {
      let key = assistantID;
      if (origin !== undefined) {
        key = originKey(assistantID, origin);
      }
      entries.delete(key);
      entries.set(key, { assistantID, refusal, setAt: now() });
      if (entries.size > limit) {
        entries.delete(entries.keys().next().value ?? key);
      }
    },
    forget: (assistantID) => {
      for (const [key, entry] of entries) {
        if (entry.assistantID === assistantID) {
          entries.delete(key);
        }
      }
    },
  };
}
