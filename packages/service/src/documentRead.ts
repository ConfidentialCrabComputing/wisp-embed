import {
  documentKindOf,
  mediaTypeOf,
} from "@usewisp/embed-protocol/documentKind";
import type {
  DocumentMediaType,
  DocumentRefusal,
} from "@usewisp/embed-protocol/documentKind";
import { officeText } from "./documentOffice.js";
import { pdfText } from "./documentPdf.js";
import { hasText, SegmentCollector } from "./documentText.js";
import type { DocumentText } from "./documentText.js";
import { openZip } from "./documentZip.js";

export type ReadDocument =
  | {
      kind: "read";
      mediaType: DocumentMediaType;
      document: DocumentText;
      pageCount: number | undefined;
    }
  | { kind: "unreadable"; mediaType: DocumentMediaType }
  | { kind: "refused"; reason: DocumentRefusal };

const decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: false });

function plainText(bytes: Uint8Array): DocumentText {
  const collector = new SegmentCollector();
  collector.add(decoder.decode(bytes));
  return collector.result();
}

async function extracted(
  name: string,
  bytes: Uint8Array,
): Promise<ReadDocument> {
  const kind = documentKindOf(name, bytes);
  if (typeof kind === "string") {
    return { kind: "refused", reason: kind };
  }
  const mediaType = mediaTypeOf(kind);
  try {
    if (kind.kind === "pdf") {
      const read = await pdfText(bytes);
      return { kind: "read", mediaType, ...read };
    }
    if (kind.kind === "office") {
      const read = officeText(
        kind.office,
        openZip(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)),
      );
      return { kind: "read", mediaType, ...read };
    }
    return {
      kind: "read",
      mediaType,
      document: plainText(bytes),
      pageCount: undefined,
    };
  } catch {
    return { kind: "unreadable", mediaType };
  }
}

/*
 * Reads a document's text by its kind. A file whose parser fails (damaged,
 * password-protected, a scan with no text, a hostile archive) or that holds
 * no text is unreadable, never an error: the caller keeps it and the model
 * gets a note instead of its text.
 */
export async function readDocument(
  name: string,
  bytes: Uint8Array,
): Promise<ReadDocument> {
  const read = await extracted(name, bytes);
  if (read.kind === "read" && !hasText(read.document)) {
    return { kind: "unreadable", mediaType: read.mediaType };
  }
  return read;
}
