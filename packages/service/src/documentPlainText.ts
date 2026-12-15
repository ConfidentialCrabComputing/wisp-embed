import { hasText, maxDocumentCharacters, SegmentCollector } from "./documentText.js";
import type { DocumentText } from "./documentText.js";
import type { ReadDocument } from "./documentRead.js";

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

/*
 * Reads a plain text file in the service process. It loads no parser, so a
 * file of another kind can never reach pdf.js or the Office readers here. A
 * file that is not UTF-8 or that holds no text is unreadable.
 */
export function readPlainText(bytes: Uint8Array): ReadDocument {
  const mediaType = "text/plain";
  let document: DocumentText;
  try {
    document = plainText(bytes);
  } catch {
    return { kind: "unreadable", mediaType };
  }
  if (!hasText(document)) {
    return { kind: "unreadable", mediaType };
  }
  return { kind: "read", mediaType, document, pageCount: undefined };
}
