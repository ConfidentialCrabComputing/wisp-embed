import { randomUUID } from "node:crypto";
import type { ToolResult } from "@wisp-embed/protocol/turn";
import type pg from "pg";
import { appendImages, imagesOf } from "./conversationImages.js";
import { appendContextualUpdates, appendEntry, entriesOf, insertConversation, latestContextualUpdates, lockConversation, releaseLease, setHistoryStart, stampLastMessage, takeLease } from "./conversations.js";
import type { LockedConversation, StoredContextualUpdate, StoredConversation, StoredEntry } from "./conversations.js";
import { inTransaction } from "./database.js";
import type { Queryable } from "./database.js";
import { openHistoryStart, openTitle, sealHistoryStart, sealTitle } from "./entryCodec.js";
import type { ConversationScope, EntryContent, StoredImage } from "./entryCodec.js";
import type { CheckedImage } from "./imageCheck.js";
import { shownImageMessages } from "./imageSelection.js";
import type { AssembledRequest } from "./requestAssembly.js";
import { StoredDataIntegrityError } from "./sealedBox.js";
import { reachedLimit } from "./turnLimits.js";
import type { LimitHit, TurnLimits } from "./turnLimits.js";
import { placeHold, recordUsage, releaseHold } from "./usageLedger.js";
import type { UsageRecord } from "./usageLedger.js";

export type TurnInput = ({ kind: "message"; text: string; images: CheckedImage[]; provisionalTitle: string } | { kind: "results"; roundTurnID: string; results: ToolResult[] }) & { contextualUpdates: string[]; createsConversation: boolean };

export interface ConversationSnapshot {
  turnID: string;
  entries: StoredEntry[];
  contextualUpdates: StoredContextualUpdate[];
  historyStart: number;
  images: Map<number, StoredImage[]>;
}

type Refusal = "toolResultsRequired" | "toolResultsMismatch";

export interface PreparedRequest {
  assembled: AssembledRequest | undefined;
  holdTokens: number;
}

export interface TurnSettings {
  limits: TurnLimits;
  leaseSeconds: number;
  readsImages: boolean;
  prepare: (snapshot: ConversationSnapshot) => PreparedRequest;
}

export type Acceptance = ({ state: "accepted"; expiresAt: string; prepared: PreparedRequest; conversationKey: string } & ConversationSnapshot) | ({ state: "limit" } & LimitHit) | { state: "notFound" | "busy" | Refusal };

export type Settlement = "stored" | "expired" | "deleted";

const openingKinds: readonly string[] = ["endUserMessage", "toolResults"];
const titleHoldSeconds = 120;
export const settleAttempts = 3;
export const settleRetryMs = 100;

class Refused extends Error {
  constructor(readonly acceptance: Exclude<Acceptance, { state: "accepted" }>) {
    super("A refused Turn rolls back what it wrote");
  }
}

const insertAttempts = 3;

/*
 * Decides what opens a Turn, from the authenticated entries alone and before
 * anything is written. A message is refused while the last entry is a round
 * of calls. Results must name that round and answer each of its calls exactly
 * once; they are put in call order.
 */
function openingOf(input: TurnInput, entries: StoredEntry[]): EntryContent | Refusal {
  const last = entries.at(-1);
  if (input.kind === "message" && last?.content.kind === "toolCalls") {
    return "toolResultsRequired";
  }
  if (input.kind === "message" && input.images.length > 0) {
    const images = input.images.map((image) => ({ mediaType: image.mediaType, byteLength: image.bytes.length, width: image.width, height: image.height }));
    return { kind: "endUserMessage", text: input.text, images };
  }
  if (input.kind === "message") {
    return { kind: "endUserMessage", text: input.text };
  }
  if (last?.content.kind !== "toolCalls" || last.turnID !== input.roundTurnID) {
    return "toolResultsMismatch";
  }
  const byID = new Map(input.results.map((result) => [result.callID, result]));
  const ordered = last.content.calls.map((call) => byID.get(call.callID)).filter((result) => result !== undefined);
  if (byID.size !== input.results.length || ordered.length !== input.results.length || ordered.length !== last.content.calls.length) {
    return "toolResultsMismatch";
  }
  return { kind: "toolResults", results: ordered };
}

/*
 * Locks the End User's Conversation, first inserting it when a creating
 * message Turn finds none. A Conversation deleted between a conflicting
 * insert and the lock is inserted again, a few times at most.
 */
async function lockOrInsert(client: Queryable, scope: ConversationScope, conversationID: string, input: TurnInput): Promise<(LockedConversation & { inserted: boolean }) | undefined> {
  const creates = input.createsConversation && input.kind === "message";
  for (let attempt = 0; attempt < insertAttempts; attempt += 1) {
    let inserted = false;
    if (creates) {
      inserted = await insertConversation(client, scope, conversationID);
    }
    const locked = await lockConversation(client, scope, conversationID);
    if (locked) {
      return { ...locked, inserted };
    }
    if (!creates) {
      return undefined;
    }
  }
  return undefined;
}

/*
 * Opens a Turn in one transaction, under a row lock: authenticates the
 * Conversation's sealed title and its entries, refuses a Conversation whose
 * lease is still live and decides what opens the Turn (refusals write
 * nothing). It records a Turn whose lease expired as turnExpired only when
 * its own opening entry is the last one (a lease without one was not written
 * by a Turn), appends the opening entry with its images and the Contextual
 * Updates sent with it, and prepares the model request from the snapshot
 * (the entries ending with the opening one, the latest Contextual Updates,
 * the stored history start and the images the model is shown). Only then
 * does it check the limits, so the Organization waits for no image or
 * request: a message over a limit is rolled back, results over a limit stay
 * stored, stamping the last message time, without a lease or a model call.
 * An admitted Turn takes the lease, stamps the last message time, titles an
 * untitled Conversation with a message's provisional title and holds the
 * tokens its request may use. A creating message Turn inserts a missing
 * Conversation first; every refusal of a Conversation it inserted rolls the
 * insertion back.
 */
export async function acceptTurn(pool: pg.Pool, scope: ConversationScope, conversationID: string, input: TurnInput, settings: TurnSettings): Promise<Acceptance> {
  try {
    return await inTransaction(pool, (client) => openTurn(client, scope, conversationID, input, settings));
  } catch (error) {
    if (error instanceof Refused) {
      return error.acceptance;
    }
    throw error;
  }
}

async function openTurn(client: Queryable, scope: ConversationScope, conversationID: string, input: TurnInput, settings: TurnSettings): Promise<Acceptance> {
  const locked = await lockOrInsert(client, scope, conversationID, input);
  if (!locked) {
    return { state: "notFound" };
  }
  const acceptance = await openLocked(client, scope, conversationID, input, settings, locked);
  if (locked.inserted && acceptance.state !== "accepted") {
    throw new Refused(acceptance);
  }
  return acceptance;
}

async function openLocked(client: Queryable, scope: ConversationScope, conversationID: string, input: TurnInput, settings: TurnSettings, locked: LockedConversation): Promise<Acceptance> {
  const titleContext = { ...scope, conversationID };
  let title = locked.title;
  if (openTitle(titleContext, locked.title).state === "untitled" && input.kind === "message") {
    title = sealTitle(titleContext, { state: "provisional", title: input.provisionalTitle });
  }
  if (locked.leaseActive) {
    return { state: "busy" };
  }
  const entries = await entriesOf(client, scope, conversationID);
  const last = entries.at(-1);
  if (locked.leaseTurnID && (last?.turnID !== locked.leaseTurnID || !openingKinds.includes(last.content.kind))) {
    throw new StoredDataIntegrityError();
  }
  const opening = openingOf(input, entries);
  if (typeof opening === "string") {
    return { state: opening };
  }
  if (locked.leaseTurnID) {
    entries.push(await appendEntry(client, scope, conversationID, locked.leaseTurnID, { kind: "turnFailed", reason: "turnExpired" }));
  }
  const turnID = randomUUID();
  const opened = await appendEntry(client, scope, conversationID, turnID, opening);
  entries.push(opened);
  if (input.kind === "message") {
    await appendImages(client, scope, conversationID, opened.sequence, input.images);
  }
  await appendContextualUpdates(client, scope, conversationID, input.contextualUpdates);
  let historyStart = 0;
  if (locked.historyStart) {
    historyStart = openHistoryStart(titleContext, locked.historyStart);
  }
  let images = new Map<number, StoredImage[]>();
  if (settings.readsImages) {
    images = await imagesOf(client, scope, conversationID, shownImageMessages(entries, turnID));
  }
  const snapshot = { turnID, entries, contextualUpdates: await latestContextualUpdates(client, scope, conversationID), historyStart, images };
  const prepared = settings.prepare(snapshot);
  const hit = await reachedLimit(client, scope, settings.limits);
  if (hit && input.kind === "message") {
    throw new Refused({ state: "limit", ...hit });
  }
  if (hit) {
    await stampLastMessage(client, scope, conversationID);
    return { state: "limit", ...hit };
  }
  const expiresAt = await takeLease(client, scope, conversationID, { turnID, seconds: settings.leaseSeconds, title });
  await placeHold(client, scope, turnID, prepared.holdTokens, settings.leaseSeconds);
  return { state: "accepted", expiresAt, prepared, conversationKey: locked.conversationKey, ...snapshot };
}

function settledBefore(entries: StoredEntry[], turnID: string): boolean {
  return entries.some((entry) => entry.turnID === turnID && (entry.content.kind === "assistantMessage" || entry.content.kind === "toolCalls" || (entry.content.kind === "turnFailed" && entry.content.reason !== "turnExpired")));
}

/*
 * Stores, in one transaction under the Conversation's row lock, a Turn's
 * usage in place of its hold, then its outcome, the history start it moved
 * to if any, and releases its lease; a Turn whose exchange will be titled
 * keeps a hold for the title call. The usage is stored whatever happened to
 * the Conversation. A Turn whose expired lease another Turn took over was
 * already recorded as expired and stores nothing more, nor does a deleted
 * Conversation; a Turn whose outcome is already stored, by an attempt whose
 * commit went unacknowledged, is stored.
 */
export async function settleTurn(pool: pg.Pool, scope: ConversationScope, conversation: StoredConversation, turnID: string, settlement: { outcome: EntryContent; usage: UsageRecord[]; movedStart?: number; titleHold?: number }): Promise<Settlement> {
  const { conversationID } = conversation;
  return inTransaction(pool, async (client) => {
    let locked = await lockConversation(client, scope, conversationID);
    if (locked?.conversationKey !== conversation.conversationKey) {
      locked = undefined;
    }
    await recordUsage(client, scope, settlement.usage);
    if (locked && locked.leaseTurnID !== turnID && settledBefore(await entriesOf(client, scope, conversationID), turnID)) {
      return "stored";
    }
    await releaseHold(client, turnID);
    if (!locked) {
      return "deleted";
    }
    if (locked.leaseTurnID !== turnID) {
      return "expired";
    }
    await appendEntry(client, scope, conversationID, turnID, settlement.outcome);
    if (settlement.movedStart !== undefined) {
      await setHistoryStart(client, scope, conversationID, sealHistoryStart({ ...scope, conversationID }, settlement.movedStart));
    }
    await releaseLease(client, scope, conversationID);
    if (settlement.titleHold !== undefined) {
      await placeHold(client, scope, turnID, settlement.titleHold, titleHoldSeconds);
    }
    return "stored";
  });
}
