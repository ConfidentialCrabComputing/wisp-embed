import {
  cleanDocumentName,
  documentNameHeader,
  maxDocumentNameBytes,
} from "@usewisp/embed-protocol/document";
import {
  documentKindOf,
  mediaTypeOf,
} from "@usewisp/embed-protocol/documentKind";
import type { DocumentKind } from "@usewisp/embed-protocol/documentKind";
import type { Hono, MiddlewareHandler } from "hono";
import type pg from "pg";
import type { AssistantLimits } from "./assistantDocument.js";
import { attachmentBudgetExhausted, attachmentExceedsAssistantBudget, chargeAttachments, retryAfterSeconds } from "./attachmentUsage.js";
import { requireSessionToken } from "./browserAccess.js";
import type { DocumentReader } from "./documentChild.js";
import { ReadingQueueFull, TooManyReadsOfAssistant, TooManyReadsOfEndUser } from "./documentQueue.js";
import type { AssistantReads, ReadingQueue } from "./documentQueue.js";
import { readPlainText } from "./documentPlainText.js";
import type { ReadDocument } from "./documentRead.js";
import { completeDocument, deleteUnsentDocument, dropReservation, endUserKey, reserveDocument } from "./documentStore.js";
import type { DocumentContext, StoredDocumentRecord } from "./documentStore.js";
import { withinLimits } from "./documentText.js";
import { parseUUID } from "./fieldSchemas.js";
import type { AppContext, Environment, Http } from "./http.js";
import type { DocumentReadLogSink } from "./log.js";
import type { Keyring } from "./rootKey.js";
import type { RunningTurns } from "./runningTurns.js";

const documentRoute =
  "/v1/assistants/:assistantID/conversations/:conversationID/documents/:documentID";

export interface DocumentDependencies {
  pool: pg.Pool;
  sessionTokenKey: Buffer;
  keyring: Keyring;
  readDocument: DocumentReader;
  readingQueue: ReadingQueue;
  runningTurns: RunningTurns;
  log: DocumentReadLogSink;
}

const reservationRefusals = {
  documentProcessing: 409,
  tooManyUnsentDocuments: 409,
  conversationNotFound: 404,
} as const;

const assistantReadsRetrySeconds = 5;

class AttachmentBudgetRefused extends Error {
  constructor(readonly retryAt: string | undefined) {
    super("The Assistant's daily attachment budget refuses this document");
    this.name = "AttachmentBudgetRefused";
  }
}

async function chargeUpload(pool: pg.Pool, documentContext: DocumentContext, byteLength: number, limit: number | undefined): Promise<void> {
  if (limit === undefined) {
    return;
  }
  const outcome = await chargeAttachments(pool, { organizationID: documentContext.organizationID, assistantID: documentContext.assistantID, bytes: byteLength, limit });
  if (outcome.state === "exhausted") {
    throw new AttachmentBudgetRefused(outcome.retryAt);
  }
  if (outcome.state === "exceedsBudget") {
    throw new AttachmentBudgetRefused(undefined);
  }
}

function nameOf(context: AppContext): string | undefined {
  const encoded = context.req.header(documentNameHeader) ?? "";
  if (encoded.length > 3 * maxDocumentNameBytes) {
    return undefined;
  }
  try {
    return cleanDocumentName(decodeURIComponent(encoded));
  } catch {
    return undefined;
  }
}

function recordOf(
  context: DocumentContext,
  name: string,
  byteLength: number,
  read: Exclude<ReadDocument, { kind: "refused" }>,
): StoredDocumentRecord {
  const description: StoredDocumentRecord["description"] = {
    documentID: context.documentID,
    name,
    mediaType: read.mediaType,
    byteLength,
    characters: 0,
    readable: false,
  };
  if (read.kind === "unreadable" || !withinLimits(read.document)) {
    return { description, cut: false };
  }
  description.readable = true;
  description.characters = read.document.segments.reduce(
    (total, segment) => total + segment.text.length,
    0,
  );
  if (read.pageCount !== undefined) {
    description.pageCount = read.pageCount;
  }
  return {
    description,
    segments: read.document.segments,
    cut: read.document.cut,
  };
}

/*
 * Reads a text file in the service process, since decoding UTF-8 runs no
 * parser to isolate, and any other file in a child process once the reading
 * queue gives it a reader, within the Assistant's cap on concurrent reads.
 * The file's bytes are charged to the Assistant's daily attachment budget
 * just before the read, so a read the queue refuses charges nothing, and a
 * refused charge reads nothing. Logs the time the read waited in the queue
 * and the time it took, never the file's name.
 */
async function readLogged(dependencies: DocumentDependencies, documentContext: DocumentContext, limits: AssistantLimits, name: string, bytes: Uint8Array, kind: DocumentKind): Promise<ReadDocument> {
  const queued = performance.now();
  const charge = () => chargeUpload(dependencies.pool, documentContext, bytes.length, limits.attachmentBytesPerDay);
  if (kind.kind === "text") {
    await charge();
    const read = readPlainText(bytes);
    dependencies.log({ route: "documentRead", reader: "service", waitMs: 0, durationMs: Math.round(performance.now() - queued) });
    return read;
  }
  const assistantReads: AssistantReads = { assistantID: documentContext.assistantID, limit: limits.concurrentDocumentReads };
  let started = queued;
  const read = await dependencies.readingQueue.run(
    documentContext.organizationID,
    endUserKey(documentContext),
    async () => {
      started = performance.now();
      await charge();
      return dependencies.readDocument(name, bytes, mediaTypeOf(kind));
    },
    assistantReads,
  );
  dependencies.log({ route: "documentRead", reader: "child", waitMs: Math.round(started - queued), durationMs: Math.round(performance.now() - started) });
  return read;
}

/*
 * Receives one document of an End User before the message that sends it:
 * its raw bytes as the body, its name in the x-document-name header. The
 * kind is checked from the bytes first, so a refused file reserves nothing.
 * The document ID is reserved in the Conversation, then the text is read,
 * a PDF or Office file in a child process, one at a time per End User, and
 * stored sealed;
 * the bytes are never stored. The same ID answers the stored description
 * again.
 */
export function registerDocumentRoutes(
  app: Hono<Environment>,
  http: Http,
  dependencies: DocumentDependencies,
): void {
  const { pool } = dependencies;
  const limitBody: MiddlewareHandler<Environment> = (context, next) =>
    http.limitBody(
      context.get("admission").assistant.document.limits.documentBytes,
    )(context, next);
  app.put(
    documentRoute,
    requireSessionToken(http, dependencies),
    limitBody,
    async (context) => {
      if (
        (context.req.header("content-type") ?? "")
          .split(";", 1)[0]
          ?.trim()
          .toLowerCase() !== "application/octet-stream"
      ) {
        return http.fail(context, 415, "unsupportedMediaType");
      }
      const conversationID = parseUUID(context.req.param("conversationID"));
      const documentID = parseUUID(context.req.param("documentID"));
      if (!conversationID || !documentID) {
        return http.fail(context, 404, "conversationNotFound");
      }
      if (context.get("admission").assistant.document.limits.documentsPerMessage === 0) {
        return http.fail(context, 409, "documentsNotAccepted");
      }
      const name = nameOf(context);
      if (!name) {
        return http.invalid(context, [
          {
            path: documentNameHeader,
            message:
              "The document's name is missing, longer than 255 bytes or holds characters a name cannot hold",
          },
        ]);
      }
      const bytes = new Uint8Array(await context.req.arrayBuffer());
      if (bytes.length === 0) {
        return http.invalid(context, [
          { path: "body", message: "The document is empty" },
        ]);
      }
      const kind = documentKindOf(name, bytes);
      if (typeof kind === "string") {
        return http.fail(context, 415, kind);
      }
      const { attachmentBytesPerDay } = context.get("admission").assistant.document.limits;
      if (attachmentBytesPerDay !== undefined && bytes.length > attachmentBytesPerDay) {
        return http.fail(context, 409, attachmentExceedsAssistantBudget);
      }
      const documentContext = {
        ...context.get("admission").scope,
        conversationID,
        documentID,
      };
      const reservation = await reserveDocument(pool, documentContext, () => dependencies.runningTurns.documentsRunning(documentContext));
      if (reservation.kind === "existing") {
        return http.reply(context, 200, reservation.record.description);
      }
      if (reservation.kind !== "reserved") {
        return http.fail(
          context,
          reservationRefusals[reservation.kind],
          reservation.kind,
        );
      }
      const { conversationKey } = reservation;
      let completed = false;
      try {
        const read = await readLogged(dependencies, documentContext, context.get("admission").assistant.document.limits, name, bytes, kind);
        if (read.kind === "refused") {
          return http.fail(context, 415, read.reason);
        }
        const record = recordOf(documentContext, name, bytes.length, read);
        completed = await completeDocument(pool, documentContext, conversationKey, record);
        if (!completed) {
          return http.fail(context, 404, "conversationNotFound");
        }
        return http.reply(context, 201, record.description);
      } catch (error) {
        if (error instanceof AttachmentBudgetRefused) {
          const { retryAt } = error;
          if (retryAt === undefined) {
            return http.fail(context, 409, attachmentExceedsAssistantBudget);
          }
          context.header("retry-after", retryAfterSeconds(retryAt));
          return http.reply(context, 429, { error: attachmentBudgetExhausted, retryAt });
        }
        if (error instanceof TooManyReadsOfAssistant) {
          context.header("retry-after", String(assistantReadsRetrySeconds));
          return http.fail(context, 429, "assistantDocumentReaderBusy");
        }
        if (error instanceof TooManyReadsOfEndUser) {
          return http.fail(context, 429, "documentReaderBusy");
        }
        if (error instanceof ReadingQueueFull) {
          return http.fail(context, 503, "documentReaderBusy");
        }
        throw error;
      } finally {
        if (!completed) {
          await dropReservation(pool, conversationKey, documentID);
        }
      }
    },
  );

  app.delete(documentRoute, requireSessionToken(http, dependencies, "admit"), async (context) => {
    const conversationID = parseUUID(context.req.param("conversationID"));
    const documentID = parseUUID(context.req.param("documentID"));
    const deleted = conversationID && documentID && (await deleteUnsentDocument(pool, { ...context.get("admission").scope, conversationID, documentID }));
    if (!deleted) {
      return http.fail(context, 404, "documentNotFound");
    }
    return http.noContent(context);
  });
}
