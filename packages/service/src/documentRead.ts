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
import { hasText, maxDocumentCharacters, SegmentCollector } from "./documentText.js";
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

const maxReplacedShare = 0.01;
const maxTextBytes = 4 * maxDocumentCharacters + 4;

/*
 * Decodes a text file as UTF-8, up to the bytes that can hold one character
 * more than a document keeps, so a large file costs no more than the text the
 * service keeps, and a character cut at that end is left out. A file with a
 * few bytes that are not UTF-8 keeps its text with U+FFFD in their place; one
 * where more than 1% of the characters it keeps would be U+FFFD is in another
 * encoding, and throws, so it is stored as unreadable instead of as garbage.
 */
function utf8Text(bytes: Uint8Array): string {
  const head = bytes.subarray(0, maxTextBytes);
  const options = { stream: bytes.length > maxTextBytes };
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(head, options);
  } catch {
    const text = new TextDecoder("utf-8").decode(head, options);
    const kept = text.slice(0, maxDocumentCharacters);
    let replaced = 0;
    for (let at = kept.indexOf("\uFFFD"); at !== -1; at = kept.indexOf("\uFFFD", at + 1)) {
      replaced += 1;
    }
    if (replaced > kept.length * maxReplacedShare) {
      throw new Error("The text is not UTF-8");
    }
    return text;
  }
}

function plainText(bytes: Uint8Array): DocumentText {
  const collector = new SegmentCollector();
  collector.add(utf8Text(bytes));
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
