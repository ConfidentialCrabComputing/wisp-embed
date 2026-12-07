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
import { expectOK, failureOf, isResponse, parsed } from "./transport.js";
import type { Transport } from "./transport.js";
import type { ConversationEvent, TurnOutcome } from "./turnStream.js";

export type InvalidDocumentReason =
  | "documentsNotAccepted"
  | "documentTooLarge"
  | "documentNameNotAllowed"
  | "unsupportedDocument"
  | "legacyOffice"
  | "protectedOffice"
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

export interface DocumentTarget {
  transport: Transport;
  assistantID: string;
  conversationID: string;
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

export async function prepareDocument(target: DocumentTarget, capabilities: Capabilities, file: Blob, name: string, signal?: AbortSignal): Promise<PreparedDocument> {
  const cleaned = await checkedDocument(file, name, capabilities);
  const documentID = crypto.randomUUID();
  const description = await uploadDocument(target, file, cleaned, documentID, signal);
  return { conversationID: target.conversationID, file, documentID, description, sent: false };
}

export async function uploadDocument(
  target: DocumentTarget,
  file: Blob,
  name: string,
  documentID: string,
  signal?: AbortSignal,
): Promise<DocumentDescription> {
  const answer = await target.transport.send(
    documentPath(target.assistantID, target.conversationID, documentID),
    {
      method: "PUT",
      body: file,
      contentType: "application/octet-stream",
      headers: { [documentNameHeader]: encodeURIComponent(name) },
      signal,
    },
  );
  if (!isResponse(answer) || (answer.status !== 200 && answer.status !== 201)) {
    throw await failureOf(answer);
  }
  return parsed(answer, documentDescriptionSchema);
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

export function acceptedOn(event: ConversationEvent, accepted: () => void, onEvent: ((event: ConversationEvent) => void) | undefined): void {
  if (event.kind === "turn.started") {
    accepted();
  }
  onEvent?.(event);
}

/*
 * Sends a message with its prepared documents. When the service no longer
 * holds one of them (it expired after 15 minutes, or an earlier message sent
 * it), each document is uploaded again under a new ID and the message is
 * sent once more. The documents count as sent once the service starts the
 * message's Turn, which is when it took them.
 */
export async function sendWithDocuments(
  target: DocumentTarget,
  documents: PreparedDocument[],
  send: (documentIDs: string[], accepted: () => void) => Promise<TurnOutcome>,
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
  for (const document of documents) {
    document.documentID = crypto.randomUUID();
    document.sent = false;
    document.description = await uploadDocument(target, document.file, document.description.name, document.documentID);
  }
  return send(
    documents.map((document) => document.documentID),
    accepted,
  );
}
