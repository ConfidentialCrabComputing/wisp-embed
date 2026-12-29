import type { Capabilities } from "@usewisp/embed-protocol/capabilities";
import {
  cleanDocumentName,
  documentDescriptionSchema,
  documentNameHeader,
  documentPath,
} from "@usewisp/embed-protocol/document";
import type { DocumentDescription } from "@usewisp/embed-protocol/document";
import {
  documentKindOf,
  textScanBytes,
} from "@usewisp/embed-protocol/documentKind";
import { expectOK, failureOf, isResponse, parsed, RequestFailed } from "./transport.js";
import type { Transport } from "./transport.js";
import { failedSendOutcome } from "./turnStream.js";
import type { TurnOutcome } from "./turnStream.js";

export type InvalidDocumentReason =
  | "documentsNotAccepted"
  | "documentTooLarge"
  | "documentNameNotAllowed"
  | "unsupportedDocument"
  | "legacyOffice"
  | "protectedOffice"
  | "tooManyDocuments"
  | "documentOfAnotherConversation";

export class InvalidDocument extends Error {
  constructor(readonly reason: InvalidDocumentReason) {
    super(reason);
    this.name = "InvalidDocument";
  }
}

/*
 * A document uploaded to a Conversation and not sent yet. Its description
 * says whether the service could read its text. A message sends it once;
 * after that it is spent, and the same file goes with another message only
 * when it is prepared again.
 */
export interface PreparedDocument {
  readonly conversationID: string;
  readonly file: Blob;
  documentID: string;
  description: DocumentDescription;
  sent: boolean;
}

export interface UploadSlots {
  running: number;
  waiting: (() => void)[];
}

export interface DocumentTarget {
  transport: Transport;
  assistantID: string;
  conversationID: string;
  uploads: UploadSlots;
}

/*
 * Checks a document against the Assistant's capabilities and its kind from
 * its first bytes, before anything is sent, with the reasons the service
 * would give.
 */
export async function checkedDocument(
  file: Blob,
  name: string,
  capabilities: Capabilities,
): Promise<string> {
  const { documents } = capabilities;
  if (!documents || documents.maxDocumentsPerMessage === 0) {
    throw new InvalidDocument("documentsNotAccepted");
  }
  if (file.size === 0 || file.size > documents.maxDocumentBytes) {
    throw new InvalidDocument("documentTooLarge");
  }
  const cleaned = cleanDocumentName(name);
  if (!cleaned) {
    throw new InvalidDocument("documentNameNotAllowed");
  }
  const kind = documentKindOf(
    cleaned,
    new Uint8Array(await file.slice(0, textScanBytes).arrayBuffer()),
  );
  if (typeof kind === "string") {
    throw new InvalidDocument(kind);
  }
  return cleaned;
}

export interface HeldDocuments {
  uploading: number;
  prepared: Set<PreparedDocument>;
}

export function heldDocuments(): HeldDocuments {
  return { uploading: 0, prepared: new Set() };
}

export function dropSentDocuments(held: HeldDocuments): void {
  for (const document of held.prepared) {
    if (document.sent) {
      held.prepared.delete(document);
    }
  }
}

function heldCount(held: HeldDocuments): number {
  dropSentDocuments(held);
  return held.uploading + held.prepared.size;
}

/*
 * Prepares a document for the next message of a Conversation. Two groups
 * count against the Assistant's maxDocumentsPerMessage: the prepared documents
 * not sent or removed, and the uploads that still run. A document past that
 * count is refused before its upload.
 */
export async function prepareDocument(target: DocumentTarget, held: HeldDocuments, capabilities: Capabilities, file: Blob, name: string, signal?: AbortSignal): Promise<PreparedDocument> {
  const cleaned = await checkedDocument(file, name, capabilities);
  if (heldCount(held) >= (capabilities.documents?.maxDocumentsPerMessage ?? 0)) {
    throw new InvalidDocument("tooManyDocuments");
  }
  held.uploading += 1;
  try {
    const documentID = crypto.randomUUID();
    const description = await uploadDocument(target, file, cleaned, documentID, signal);
    const document = { conversationID: target.conversationID, file, documentID, description, sent: false };
    held.prepared.add(document);
    return document;
  } finally {
    held.uploading -= 1;
  }
}

export const busyRetryMs = 1000;
export const maxBusyMs = 120_000;
export const maxBusyRetries = 3;
export const maxBusyBackoffMs = 8000;

const assistantBusy = "assistantDocumentReaderBusy";

/*
 * The wait before the next attempt of a busy upload: an exponential backoff
 * from a second, at most eight seconds, with jitter over its upper half, and
 * never before the time the service gave.
 */
export function busyDelay(retry: number, retryAt: string | undefined, now: number): number {
  const base = Math.min(busyRetryMs * 2 ** retry, maxBusyBackoffMs);
  const backoff = base / 2 + Math.random() * (base / 2);
  if (retryAt === undefined) {
    return backoff;
  }
  return Math.max(backoff, Date.parse(retryAt) - now);
}
export const maxUploadsAtOnce = 2;

export function uploadSlots(): UploadSlots {
  return { running: 0, waiting: [] };
}

function waitForSlot(slots: UploadSlots, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new RequestFailed("aborted"));
      return;
    }
    const leave = () => {
      slots.waiting.splice(slots.waiting.indexOf(start), 1);
      reject(new RequestFailed("aborted"));
    };
    const start = () => {
      signal?.removeEventListener("abort", leave);
      resolve();
    };
    slots.waiting.push(start);
    signal?.addEventListener("abort", leave, { once: true });
  });
}

/*
 * Runs at most two uploads of a client at a time, as many as the service
 * reads or keeps waiting for one End User, so documents picked together wait
 * here instead of being sent whole and refused as busy. A finished upload
 * hands its slot straight to the next waiting one; a waiting upload whose
 * signal aborts leaves the queue at once.
 */
async function inUploadSlot<T>(slots: UploadSlots, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  if (slots.running < maxUploadsAtOnce) {
    slots.running += 1;
  } else {
    await waitForSlot(slots, signal);
  }
  try {
    return await work();
  } finally {
    const next = slots.waiting.shift();
    if (next) {
      next();
    } else {
      slots.running -= 1;
    }
  }
}

function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new RequestFailed("aborted"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new RequestFailed("aborted"));
      },
      { once: true },
    );
  });
}

/*
 * Uploads a document, in one of the client's upload slots, and answers its
 * description once the service read it. While the service answers that its
 * readers are busy (this End User's places taken from another tab, or too
 * many documents waiting in the service), the SDK sends it again after
 * busyDelay, for at most two minutes from the first attempt, even when the
 * wait ends late, as in a tab that slept. When the
 * Assistant's reads are all taken, it sends it again at most three times
 * within those two minutes. An abort stops the wait.
 */
export async function uploadDocument(target: DocumentTarget, file: Blob, name: string, documentID: string, signal?: AbortSignal): Promise<DocumentDescription> {
  return inUploadSlot(target.uploads, signal, async () => {
    const giveUpAt = Date.now() + maxBusyMs;
    let assistantRetries = 0;
    for (let retry = 0; ; retry += 1) {
      const answer = await target.transport.send(documentPath(target.assistantID, target.conversationID, documentID), {
        method: "PUT",
        body: file,
        contentType: "application/octet-stream",
        headers: { [documentNameHeader]: encodeURIComponent(name) },
        signal,
      });
      if (isResponse(answer) && (answer.status === 200 || answer.status === 201)) {
        return parsed(answer, documentDescriptionSchema);
      }
      const failure = await failureOf(answer);
      if (failure.code === assistantBusy) {
        assistantRetries += 1;
      }
      if ((failure.code !== "documentReaderBusy" && failure.code !== assistantBusy) || assistantRetries > maxBusyRetries) {
        throw failure;
      }
      const delay = busyDelay(retry, failure.retryAt, Date.now());
      if (Date.now() + delay >= giveUpAt) {
        throw failure;
      }
      await pause(delay, signal);
      if (Date.now() >= giveUpAt) {
        throw failure;
      }
    }
  });
}

export async function deleteDocument(
  target: DocumentTarget,
  documentID: string,
  signal?: AbortSignal,
): Promise<void> {
  await expectOK(
    await target.transport.send(
      documentPath(target.assistantID, target.conversationID, documentID),
      { method: "DELETE", signal },
    ),
    204,
  );
}

function refusedAsMissing(outcome: TurnOutcome): boolean {
  return outcome.status === "failed" && outcome.code === "documentNotFound";
}

/*
 * Sends a message with its prepared documents. When the service no longer
 * holds one of them (it expired after 15 minutes, or an earlier message sent
 * it), each document is uploaded again under a new ID, with the send's
 * signal, and the message is sent once more. The handles take their new IDs
 * only once every upload succeeded; a failed upload ends the send as a failed
 * outcome at once, and every new ID, the failed one included since the
 * service may have stored it before the failure, is deleted in the
 * background, at best effort, since nothing could send them. The documents count as sent once the service stores the message,
 * which is when it took them, even when a lost response leaves the Turn to
 * be recovered from a read.
 */
export async function sendWithDocuments(
  target: DocumentTarget,
  documents: PreparedDocument[],
  send: (documentIDs: string[], accepted: () => void) => Promise<TurnOutcome>,
  signal?: AbortSignal,
): Promise<TurnOutcome> {
  if (documents.some((document) => document.conversationID !== target.conversationID)) {
    throw new InvalidDocument("documentOfAnotherConversation");
  }
  const accepted = () => {
    for (const document of documents) {
      document.sent = true;
    }
  };
  const outcome = await send(
    documents.map((document) => document.documentID),
    accepted,
  );
  if (documents.length === 0 || !refusedAsMissing(outcome)) {
    return outcome;
  }
  const allocated: string[] = [];
  const uploaded: { document: PreparedDocument; documentID: string; description: DocumentDescription }[] = [];
  try {
    for (const document of documents) {
      const documentID = crypto.randomUUID();
      allocated.push(documentID);
      uploaded.push({ document, documentID, description: await uploadDocument(target, document.file, document.description.name, documentID, signal) });
    }
  } catch (error) {
    void Promise.allSettled(allocated.map((documentID) => deleteDocument(target, documentID)));
    return failedSendOutcome(error);
  }
  for (const { document, documentID, description } of uploaded) {
    document.documentID = documentID;
    document.description = description;
    document.sent = false;
  }
  return send(
    documents.map((document) => document.documentID),
    accepted,
  );
}
