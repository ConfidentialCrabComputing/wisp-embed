import { randomUUID } from "node:crypto";
import type { ConversationScope } from "./entryCodec.js";

export type TurnDecision = "cancelled" | "finished" | "failed";

export interface RunningNote {
  noteID: string;
  messageID: string;
  creates: boolean;
  acceptedAt: Date;
  reservedAt: number;
  order: number;
  endUser: string;
  opened: boolean;
  assistant: string;
  admittedTurnID: string | undefined;
  cancel: AbortController;
  decided: Promise<TurnDecision>;
  decide: (decision: TurnDecision) => void;
  leaseUntil?: number;
}

export interface LiveTurns {
  endUser: number;
  assistantTurnIDs: string[];
}

interface KeyLock {
  readers: number;
  writing: boolean;
  writers: (() => void)[];
  readersWaiting: (() => void)[];
}

export interface RunningTurns {
  shared: <T>(key: string, work: () => Promise<T>) => Promise<T>;
  exclusive: <T>(key: string, work: () => Promise<T>) => Promise<T>;
  note: (key: string) => RunningNote | undefined;
  reserve: (key: string, scope: ConversationScope, turn: { messageID: string; creates: boolean }) => RunningNote;
  drop: (key: string, noteID: string) => void;
  runningBefore: (note: RunningNote) => LiveTurns;
  runningOn: (organizationID: string, assistantID: string) => number;
  forbid: (key: string, messageID: string) => void;
  forbidden: (key: string, messageID: string) => boolean;
  undone: (key: string, messageID: string) => void;
  wasUndone: (key: string, messageID: string) => boolean;
}

const forbiddenMs = 15 * 60 * 1000;

const maxForbiddenPerEndUser = 100;

type HeldState = "forbidden" | "undone";

interface Held {
  until: number;
  messageIDs: Map<string, { until: number; state: HeldState }>;
}

export const disconnectGraceMs = 5_000;

export function runningKey(scope: ConversationScope, conversationID: string): string {
  return `${endUserKey(scope)}/${conversationID}`;
}

function endUserOfKey(key: string): string {
  return key.slice(0, key.lastIndexOf("/"));
}

function assistantKey(organizationID: string, assistantID: string): string {
  return `${organizationID}/${assistantID}`;
}

function endUserKey(scope: ConversationScope): string {
  return `${assistantKey(scope.organizationID, scope.assistantID)}/${scope.endUserHash.toString("hex")}`;
}

/*
 * Keeps, in this process's memory only, the one Turn running on each of an
 * End User's Conversations, keyed before any row exists, with a
 * writer-preferring read/write lock per key: reads share it, while setting
 * or dropping a note and storing what a Turn writes take it alone, and a
 * waiting writer goes before readers that arrive after it. A key's lock and
 * entry are forgotten once nothing holds, waits on or runs under it. A note
 * that is dropped undecided is decided failed. A message id cancelled before
 * its Turn arrived stays forbidden on its key for 15 minutes, the life of a
 * Session Token, in this process only; a message id whose Turn was taken
 * back after a billing refusal stays known as undone for as long, so a
 * later Stop finds it ended. Each End User keeps at most 100 such ids, the
 * oldest going first, so one End User cannot push out another's.
 */
export function createRunningTurns(): RunningTurns {
  const notes = new Map<string, RunningNote>();
  const locks = new Map<string, KeyLock>();
  const heldByEndUser = new Map<string, Held>();
  let reserved = 0;
  const lockOf = (key: string): KeyLock => {
    let lock = locks.get(key);
    if (!lock) {
      lock = { readers: 0, writing: false, writers: [], readersWaiting: [] };
      locks.set(key, lock);
    }
    return lock;
  };
  const forgetIdle = (key: string, lock: KeyLock) => {
    if (lock.readers === 0 && !lock.writing && lock.writers.length === 0 && lock.readersWaiting.length === 0) {
      locks.delete(key);
    }
  };
  const handOver = (key: string, lock: KeyLock) => {
    const writer = lock.writers[0];
    if (writer && lock.readers === 0) {
      lock.writers.shift();
      lock.writing = true;
      writer();
      return;
    }
    if (writer) {
      return;
    }
    const readers = lock.readersWaiting.splice(0);
    lock.readers += readers.length;
    for (const reader of readers) {
      reader();
    }
    forgetIdle(key, lock);
  };
  const shared = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const lock = lockOf(key);
    if (lock.writing || lock.writers.length > 0) {
      await new Promise<void>((resolve) => lock.readersWaiting.push(resolve));
    } else {
      lock.readers += 1;
    }
    try {
      return await work();
    } finally {
      lock.readers -= 1;
      handOver(key, lock);
    }
  };
  const exclusive = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const lock = lockOf(key);
    if (lock.writing || lock.readers > 0) {
      await new Promise<void>((resolve) => lock.writers.push(resolve));
    } else {
      lock.writing = true;
    }
    try {
      return await work();
    } finally {
      lock.writing = false;
      handOver(key, lock);
    }
  };
  const hold = (key: string, messageID: string, state: HeldState) => {
    const now = performance.now();
    for (const [endUser, held] of heldByEndUser) {
      if (held.until > now) {
        break;
      }
      heldByEndUser.delete(endUser);
    }
    const endUser = endUserOfKey(key);
    const held = heldByEndUser.get(endUser) ?? { until: 0, messageIDs: new Map<string, { until: number; state: HeldState }>() };
    heldByEndUser.delete(endUser);
    held.until = now + forbiddenMs;
    heldByEndUser.set(endUser, held);
    const entry = `${key}/${messageID}`;
    held.messageIDs.delete(entry);
    for (const [oldest, kept] of held.messageIDs) {
      if (kept.until > now && held.messageIDs.size < maxForbiddenPerEndUser) {
        break;
      }
      held.messageIDs.delete(oldest);
    }
    held.messageIDs.set(entry, { until: held.until, state });
  };
  const heldState = (key: string, messageID: string): HeldState | undefined => {
    const kept = heldByEndUser.get(endUserOfKey(key))?.messageIDs.get(`${key}/${messageID}`);
    if (kept === undefined || kept.until <= performance.now()) {
      return undefined;
    }
    return kept.state;
  };
  return {
    shared,
    exclusive,
    note: (key) => notes.get(key),
    reserve: (key, scope, turn) => {
      reserved += 1;
      let decide: (decision: TurnDecision) => void = () => undefined;
      const decided = new Promise<TurnDecision>((resolve) => {
        decide = resolve;
      });
      const note = { noteID: randomUUID(), messageID: turn.messageID, creates: turn.creates, acceptedAt: new Date(), reservedAt: performance.now(), order: reserved, endUser: endUserKey(scope), assistant: assistantKey(scope.organizationID, scope.assistantID), admittedTurnID: undefined, cancel: new AbortController(), decided, decide, opened: false };
      notes.set(key, note);
      return note;
    },
    drop: (key, noteID) => {
      const note = notes.get(key);
      if (note?.noteID === noteID) {
        notes.delete(key);
        note.decide("failed");
      }
    },
    forbid: (key, messageID) => hold(key, messageID, "forbidden"),
    forbidden: (key, messageID) => heldState(key, messageID) === "forbidden",
    undone: (key, messageID) => hold(key, messageID, "undone"),
    wasUndone: (key, messageID) => heldState(key, messageID) === "undone",
    runningBefore: (note) => {
      const others = [...notes.values()].filter((other) => other.assistant === note.assistant && other !== note);
      const assistantTurnIDs = others.map((other) => other.admittedTurnID).filter((turnID) => turnID !== undefined);
      return { endUser: others.filter((other) => other.endUser === note.endUser && other.order < note.order).length, assistantTurnIDs };
    },
    runningOn: (organizationID, assistantID) => {
      const assistant = assistantKey(organizationID, assistantID);
      return [...notes.values()].filter((note) => note.assistant === assistant && note.admittedTurnID !== undefined).length;
    },
  };
}
