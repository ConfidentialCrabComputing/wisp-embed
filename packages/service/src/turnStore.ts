import { randomUUID } from "node:crypto";
import type { ToolResult } from "@usewisp/embed-protocol/turn";
import type pg from "pg";
import { attachmentsFit, chargeAttachments } from "./attachmentUsage.js";
import type { AttachmentCharge, ChargeOutcome } from "./attachmentUsage.js";
import { appendImages, imagesOf } from "./conversationImages.js";
import { documentsOf, lockEndUserDocuments, markSent, readyDocuments } from "./documentStore.js";
import type { StoredDocumentRecord } from "./documentStore.js";
import { appendContextualUpdates, appendEntry, entriesOf, insertConversation, latestContextualUpdates, lockConversation, setHistoryStart, stampAccepted, stampLastMessage } from "./conversations.js";
import type { EntryTurn, LockedConversation, StoredContextualUpdate, StoredConversation, StoredEntry } from "./conversations.js";
import { inTransaction } from "./database.js";
import type { Queryable } from "./database.js";
import { openHistoryStart, openTitle, sealHistoryStart, sealTitle } from "./entryCodec.js";
import type { ConversationScope, EntryContent, StoredImage } from "./entryCodec.js";
import type { CheckedImage } from "./imageCheck.js";
import { loadedDocumentMessages } from "./documentSelection.js";
import { shownImageMessages } from "./imageSelection.js";
import type { AssembledRequest } from "./requestAssembly.js";
import type { LiveTurns } from "./runningTurns.js";
import { titleHoldSeconds } from "./titles.js";
import { exceedsAssistantBudget, limitNow, reachedLimit } from "./turnLimits.js";
import type { AdmissionRefusal, LimitHit, TurnLimits } from "./turnLimits.js";
import type { Opening } from "./turnUndo.js";
import { placeHold, recordUsage, releaseHold } from "./usageLedger.js";
import type { UsageRecord, UsageScope } from "./usageLedger.js";

export type TurnInput = ({ kind: "message"; text: string; images: CheckedImage[]; documentIDs: string[]; provisionalTitle: string } | { kind: "results"; roundTurnID: string; results: ToolResult[]; cancelled: boolean }) & { messageID: string; contextualUpdates: string[]; createsConversation: boolean };

export interface ConversationSnapshot {
  turnID: string;
  entries: StoredEntry[];
  contextualUpdates: StoredContextualUpdate[];
  historyStart: number;
  images: Map<number, StoredImage[]>;
  documents: Map<number, StoredDocumentRecord[]>;
}

type Refusal = "toolResultsRequired" | "toolResultsMismatch";

export type LinkRefusal = "organizationNotLinked" | "organizationUnavailable";

export interface PreparedRequest {
  assembled: AssembledRequest | undefined;
  holdTokens: number;
}

export interface TurnSettings {
  limits: TurnLimits;
  holdSeconds: number;
  liveTurns: () => LiveTurns;
  admit: (turnID: string) => void;
  readsImages: boolean;
  prepare: (snapshot: ConversationSnapshot) => PreparedRequest;
  linkRefusal: LinkRefusal | undefined;
}

export type Acceptance = ({ state: "accepted"; prepared: PreparedRequest; conversationKey: string; opening: Opening } & ConversationSnapshot) | ({ state: "limit" } & LimitHit) | { state: "cancelled"; turnID: string } | { state: "attachmentBudgetExhausted"; retryAt: string } | { state: "notFound" | "busy" | "documentNotFound" | "attachmentExceedsAssistantBudget" | typeof exceedsAssistantBudget | Refusal | LinkRefusal };

export type Settlement = "stored" | "deleted";
export const settleAttempts = 3;
export const settleRetryMs = 100;

function refusalOf(hit: AdmissionRefusal): Exclude<Acceptance, { state: "accepted" }> {
  if (hit === exceedsAssistantBudget) {
    return { state: exceedsAssistantBudget };
  }
  return { state: "limit", ...hit };
}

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
  if (input.kind === "message") {
    const opening: Extract<EntryContent, { kind: "endUserMessage" }> = { kind: "endUserMessage", text: input.text };
    if (input.images.length > 0) {
      opening.images = input.images.map((image) => ({ mediaType: image.mediaType, byteLength: image.bytes.length, width: image.width, height: image.height }));
    }
    return opening;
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
 * insert and the lock is inserted again, a few times at most. A Conversation
 * a document upload opened and no message was stored in yet is not found for
 * a non-creating Turn, so an upload never brings a deleted one back.
 */
async function lockOrInsert(client: Queryable, scope: ConversationScope, conversationID: string, input: TurnInput): Promise<(LockedConversation & { inserted: boolean }) | undefined> {
  const creates = input.createsConversation && input.kind === "message";
  for (let attempt = 0; attempt < insertAttempts; attempt += 1) {
    let inserted = false;
    if (creates) {
      inserted = await insertConversation(client, scope, conversationID);
    }
    const locked = await lockConversation(client, scope, conversationID);
    if (locked && (creates || !locked.awaitsFirstMessage)) {
      return { ...locked, inserted };
    }
    if (!creates) {
      return undefined;
    }
  }
  return undefined;
}

/*
 * Opens a Turn in one transaction, under a row lock, once the caller has
 * noted it running: authenticates the Conversation's sealed title and its
 * entries and decides what opens the Turn (refusals write nothing). It
 * appends the opening entry, carrying the Turn's message id, and the
 * Contextual Updates sent with it, and prepares the model request from the
 * snapshot (the entries ending with the opening one, the latest Contextual
 * Updates, the stored history start and the images the model is shown, a
 * message's own from the request). A message's images are written only once
 * the limits and the daily attachment budget, read without the lock, let it
 * through, so a refused message writes none. Only then does it check the
 * limits under the lock, so the Organization waits for no image or request:
 * a message over a limit is rolled back, results over a limit stay stored,
 * stamping the last message time, without a model call. A message's images
 * are charged to the Assistant's daily attachment budget once the other
 * limits pass, and a refused charge rolls the message back.
 * An admitted Turn stamps the last message time, titles an untitled
 * Conversation with a message's provisional title and holds the tokens its
 * request may use. A creating message Turn inserts a missing Conversation
 * first; every refusal of a Conversation it inserted rolls the insertion
 * back. An opening left without an outcome, by a Turn that stopped, does not
 * stop the next one. Results sent as cancelled close their round with a
 * cancelled failure in the same transaction, before any limit, hold or model
 * request. Results of an Organization whose Console link the route could
 * not verify stay stored the same way, then the Turn is refused with that
 * link refusal; cancelled ones answer their cancellation, as they call no
 * model.
 */
export async function acceptTurn(pool: Pick<pg.Pool, "connect">, scope: UsageScope, conversationID: string, input: TurnInput, settings: TurnSettings): Promise<Acceptance> {
  try {
    return await inTransaction(pool, (client) => openTurn(client, scope, conversationID, input, settings));
  } catch (error) {
    if (error instanceof Refused) {
      return error.acceptance;
    }
    throw error;
  }
}

async function openTurn(client: Queryable, scope: UsageScope, conversationID: string, input: TurnInput, settings: TurnSettings): Promise<Acceptance> {
  if (input.kind === "message" && input.documentIDs.length > 0) {
    await lockEndUserDocuments(client, scope);
  }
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

async function openLocked(client: Queryable, scope: UsageScope, conversationID: string, input: TurnInput, settings: TurnSettings, locked: LockedConversation & { inserted: boolean }): Promise<Acceptance> {
  const titleContext = { ...scope, conversationID };
  let title = locked.title;
  if (openTitle(titleContext, locked.title).state === "untitled" && input.kind === "message") {
    title = sealTitle(titleContext, { state: "provisional", title: input.provisionalTitle });
  }
  const entries = await entriesOf(client, scope, conversationID);
  const opening = openingOf(input, entries);
  if (typeof opening === "string") {
    return { state: opening };
  }
  if (input.kind === "message" && opening.kind === "endUserMessage" && input.documentIDs.length > 0) {
    const ready = await readyDocuments(client, scope, conversationID, locked.conversationKey, input.documentIDs);
    if (!ready) {
      throw new Refused({ state: "documentNotFound" });
    }
    opening.documents = ready.map((record) => record.description);
  }
  const turnID = randomUUID();
  const opened = await appendEntry(client, scope, conversationID, { turnID, messageID: input.messageID }, opening);
  entries.push(opened);
  if (input.kind === "message") {
    await markSent(client, locked.conversationKey, opened.sequence, input.documentIDs);
  }
  const firstUpdate = await appendContextualUpdates(client, scope, conversationID, input.contextualUpdates);
  if (input.kind === "results" && input.cancelled) {
    await appendEntry(client, scope, conversationID, { turnID, messageID: input.messageID }, { kind: "turnFailed", reason: "cancelled" });
    await stampLastMessage(client, scope, conversationID);
    return { state: "cancelled", turnID };
  }
  if (settings.linkRefusal !== undefined) {
    await stampLastMessage(client, scope, conversationID);
    return { state: settings.linkRefusal };
  }
  let historyStart = 0;
  if (locked.historyStart) {
    historyStart = openHistoryStart(titleContext, locked.historyStart);
  }
  let images = new Map<number, StoredImage[]>();
  if (settings.readsImages) {
    const shown = shownImageMessages(entries, turnID);
    images = await imagesOf(client, scope, conversationID, shown.filter((entry) => entry !== opened));
    if (input.kind === "message" && shown.includes(opened)) {
      images.set(opened.sequence, input.images);
    }
  }
  const documents = await documentsOf(client, scope, conversationID, loadedDocumentMessages(entries, turnID, historyStart));
  const snapshot = { turnID, entries, contextualUpdates: await latestContextualUpdates(client, scope, conversationID), historyStart, images, documents };
  const prepared = settings.prepare(snapshot);
  const admission = { liveTurns: settings.liveTurns, proposedTokens: prepared.holdTokens };
  if (input.kind === "message" && input.images.length > 0) {
    const early = await limitNow(client, scope, settings.limits, admission);
    if (early !== undefined) {
      throw new Refused(refusalOf(early));
    }
    await chargeImages(client, scope, input, settings.limits.attachmentBytesPerDay, attachmentsFit);
    await appendImages(client, scope, conversationID, opened.sequence, input.images);
  }
  const hit = await reachedLimit(client, scope, settings.limits, admission);
  if (hit !== undefined && input.kind === "message") {
    throw new Refused(refusalOf(hit));
  }
  if (hit !== undefined) {
    await stampLastMessage(client, scope, conversationID);
    return refusalOf(hit);
  }
  await chargeImages(client, scope, input, settings.limits.attachmentBytesPerDay, chargeAttachments);
  const stamped = await stampAccepted(client, scope, conversationID, title);
  await placeHold(client, scope, turnID, prepared.holdTokens, settings.holdSeconds);
  settings.admit(turnID);
  const admitted: Opening = {
    turnID,
    kind: input.kind,
    sequence: opened.sequence,
    inserted: locked.inserted,
    title: { before: locked.title, stamped: title },
    lastMessageAt: { before: locked.lastMessageAt, stamped },
    updates: { first: firstUpdate, count: input.contextualUpdates.length },
  };
  return { state: "accepted", prepared, conversationKey: locked.conversationKey, opening: admitted, ...snapshot };
}

/*
 * Charges a message's images to the Assistant's daily attachment budget, or
 * only checks that they fit, with the given count, inside the admission
 * transaction, so a Turn that a limit refuses later charges nothing. A
 * message without images, or an Assistant without the budget, charges
 * nothing and is never refused by it. Images larger than the whole budget
 * can never fit, and are refused as such.
 */
async function chargeImages(client: Queryable, scope: UsageScope, input: TurnInput, limit: number | undefined, count: (db: Queryable, charge: AttachmentCharge) => Promise<ChargeOutcome>): Promise<void> {
  if (limit === undefined || input.kind !== "message") {
    return;
  }
  const bytes = input.images.reduce((total, image) => total + image.bytes.length, 0);
  if (bytes === 0) {
    return;
  }
  const outcome = await count(client, { organizationID: scope.organizationID, assistantID: scope.assistantID, bytes, limit });
  if (outcome.state === "exhausted") {
    throw new Refused({ state: "attachmentBudgetExhausted", retryAt: outcome.retryAt });
  }
  if (outcome.state === "exceedsBudget") {
    throw new Refused({ state: "attachmentExceedsAssistantBudget" });
  }
}

function settledBefore(entries: StoredEntry[], turnID: string): boolean {
  return entries.some((entry) => entry.turnID === turnID && (entry.content.kind === "assistantMessage" || entry.content.kind === "toolCalls" || entry.content.kind === "turnFailed"));
}

/*
 * Stores, in one transaction under the Conversation's row lock, a Turn's
 * usage in place of its hold, then its outcome, carrying the Turn's message
 * id, the history start it moved to if any, and stamps the last message
 * time; a Turn whose exchange will be titled keeps a hold for the title
 * call. The usage is stored whatever happened to the Conversation. A
 * deleted Conversation stores nothing more; a Turn whose outcome is already
 * stored, by an attempt whose commit went unacknowledged, is stored.
 */
export async function settleTurn(pool: pg.Pool, scope: UsageScope, conversation: StoredConversation, turn: EntryTurn, settlement: { outcome: EntryContent; usage: UsageRecord[]; movedStart?: number; titleHold?: number }): Promise<Settlement> {
  const { conversationID } = conversation;
  return inTransaction(pool, async (client) => {
    let locked = await lockConversation(client, scope, conversationID);
    if (locked?.conversationKey !== conversation.conversationKey) {
      locked = undefined;
    }
    await recordUsage(client, scope, settlement.usage);
    if (locked && settledBefore(await entriesOf(client, scope, conversationID), turn.turnID)) {
      return "stored";
    }
    await releaseHold(client, turn.turnID);
    if (!locked) {
      return "deleted";
    }
    await appendEntry(client, scope, conversationID, turn, settlement.outcome);
    if (settlement.movedStart !== undefined) {
      await setHistoryStart(client, scope, conversationID, sealHistoryStart({ ...scope, conversationID }, settlement.movedStart));
    }
    await stampLastMessage(client, scope, conversationID);
    if (settlement.titleHold !== undefined) {
      await placeHold(client, scope, turn.turnID, settlement.titleHold, titleHoldSeconds);
    }
    return "stored";
  });
}
