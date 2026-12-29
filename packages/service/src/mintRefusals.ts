import { createHash } from "node:crypto";
import type { Outcome } from "./log.js";

export interface MintRefusal {
  status: 403 | 404 | 409;
  outcome: Outcome;
}

export interface MintRefusals {
  find: (assistantID: string, origin: string | undefined) => MintRefusal | undefined;
  startRead: () => number;
  remember: (read: number, assistantID: string, refusal: MintRefusal, origin?: string) => void;
  forget: (assistantID: string) => void;
}

interface Entry {
  assistantID: string;
  refusal: MintRefusal;
  setAt: number;
}

const trackedRefusals = 10_000;
const refusalLifetimeMs = 60_000;

function originKey(assistantID: string, origin: string): string {
  return `${assistantID} ${createHash("sha256").update(origin).digest("base64url")}`;
}

function setBounded<T>(entries: Map<string, T>, key: string, value: T, limit: number): void {
  entries.delete(key);
  entries.set(key, value);
  if (entries.size > limit) {
    entries.delete(entries.keys().next().value ?? key);
  }
}

/*
 * The public mint's refusals of the last minute, per Assistant, or per
 * Assistant and origin when the origin was refused. Refusals of a stored
 * Assistant are kept apart from unknown Assistants and refused origins, which
 * any caller can create, so those cannot push them out; each part keeps at
 * most `limit`, the oldest dropped first. A change to an Assistant forgets
 * its refusals, and a read that started before the change stores none.
 */
export function createMintRefusals(limit = trackedRefusals, now: () => number = () => performance.now()): MintRefusals {
  const stored = new Map<string, Entry>();
  const created = new Map<string, Entry>();
  const forgottenAt = new Map<string, number>();
  let droppedForgetAt = -Infinity;
  const get = (entries: Map<string, Entry>, key: string) => {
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
      const refusal = get(stored, assistantID) ?? get(created, assistantID);
      if (refusal || origin === undefined) {
        return refusal;
      }
      return get(created, originKey(assistantID, origin));
    },
    startRead: now,
    remember: (read, assistantID, refusal, origin) => {
      if ((forgottenAt.get(assistantID) ?? droppedForgetAt) >= read) {
        return;
      }
      const entry = { assistantID, refusal, setAt: now() };
      if (origin !== undefined) {
        setBounded(created, originKey(assistantID, origin), entry, limit);
        return;
      }
      if (refusal.status === 404) {
        setBounded(created, assistantID, entry, limit);
        return;
      }
      setBounded(stored, assistantID, entry, limit);
    },
    forget: (assistantID) => {
      forgottenAt.delete(assistantID);
      forgottenAt.set(assistantID, now());
      const [oldest] = forgottenAt;
      if (forgottenAt.size > limit && oldest) {
        forgottenAt.delete(oldest[0]);
        droppedForgetAt = oldest[1];
      }
      for (const entries of [stored, created]) {
        for (const [key, entry] of entries) {
          if (entry.assistantID === assistantID) {
            entries.delete(key);
          }
        }
      }
    },
  };
}
