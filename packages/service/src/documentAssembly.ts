import type { StoredDocumentRecord } from "./documentStore.js";
import { startOf } from "./documentText.js";
import type { TextSegment } from "./documentText.js";
import { frameThirdParty, sanitizeUntrustedText } from "./untrustedText.js";

export const unreadableDocumentNote =
  "[no text could be extracted from this document: it may be a scan, password-protected, damaged, or too slow to parse]";

export const maxDocumentRequestBytes = 2 * 1024 * 1024;

const encoder = new TextEncoder();

function byteLength(text: string): number {
  return encoder.encode(JSON.stringify(text)).byteLength - 2;
}

function rendered(segment: TextSegment): string {
  if (segment.label === undefined) {
    return segment.text;
  }
  return `--- ${segment.label} ---\n${segment.text}`;
}

function partialNote(record: StoredDocumentRecord): string {
  return `--- ${record.description.name}: Wisp read only the start of this document, at most 400,000 characters or 1,000 pages ---`;
}

function recordText(record: StoredDocumentRecord): string {
  const text = (record.segments ?? []).map(rendered).join("\n\n");
  if (record.cut) {
    return `${text}\n${partialNote(record)}`;
  }
  return text;
}

function prefixWithin(text: string, bytes: number): string {
  let end = Math.min(text.length, bytes);
  while (end > 0 && byteLength(text.slice(0, end)) > bytes) {
    end = Math.floor(end * 0.9);
  }
  return startOf(text, end);
}

function stopMarker(
  name: string,
  segments: TextSegment[],
  kept: number,
  total: number,
): string {
  const last = segments[kept - 1]?.label;
  if (last !== undefined && kept > 0) {
    return `--- ${name}: the text stops after ${last} (${kept} of ${total}); the rest does not fit in the model's context ---`;
  }
  return `--- ${name}: the text stops here; the rest does not fit in the model's context ---`;
}

/*
 * A document's text within a number of bytes, its marker included: its first
 * whole segments, or, when even the first is longer, the start of that one. A cut ends with a
 * marker built from the reader's segment labels, never from the file's text.
 * A document Wisp read only in part says so when nothing else was cut.
 */
export function cutDocument(
  record: StoredDocumentRecord,
  bytes: number,
): string {
  const segments = record.segments ?? [];
  const name = record.description.name;
  const text = recordText(record);
  if (byteLength(text) <= bytes) {
    return text;
  }
  const total = record.description.pageCount ?? segments.length;
  const marker = (kept: number) => stopMarker(name, segments, kept, total);
  const markerBytes = Math.max(
    ...Array.from({ length: segments.length + 1 }, (_, kept) => byteLength(`\n${marker(kept)}`)),
  );
  const room = Math.max(0, bytes - markerBytes);
  let kept = 0;
  let used = 0;
  for (const segment of segments) {
    const size = byteLength(rendered(segment)) + byteLength("\n\n");
    if (used + size > room) {
      break;
    }
    used += size;
    kept += 1;
  }
  if (kept === 0) {
    return `${prefixWithin(rendered(segments[0] ?? { text: "" }), room).trimEnd()}\n${marker(0)}`;
  }
  return `${segments.slice(0, kept).map(rendered).join("\n\n")}\n${marker(kept)}`;
}

function framedDocument(record: StoredDocumentRecord, position: number, text: string): string {
  const header = `[File ${position + 1}]\n`;
  const name = `File name: ${sanitizeUntrustedText(record.description.name)}`;
  if (!record.description.readable) {
    return `${header}${frameThirdParty(name)}\n${unreadableDocumentNote}`;
  }
  return `${header}${frameThirdParty(`${name}\n${text}`)}`;
}

function framingBytes(record: StoredDocumentRecord, position: number): number {
  return byteLength(`${framedDocument(record, position, "")}\n\n`);
}

/*
 * Shares the budget between a message's documents: each gets an equal part
 * of what is left, the shortest first, so a short document is never cut for
 * a long one and the room a short one leaves goes to the others.
 */
export function sharedBudgets(
  records: StoredDocumentRecord[],
  bytes: number,
): number[] {
  const order = records
    .map((record, index) => ({ index, length: byteLength(recordText(record)) }))
    .sort((a, b) => a.length - b.length);
  const shares: number[] = new Array<number>(records.length).fill(0);
  let remaining = bytes;
  for (const [position, entry] of order.entries()) {
    const share = Math.min(
      entry.length,
      Math.floor(remaining / (order.length - position)),
    );
    shares[entry.index] = share;
    remaining -= share;
  }
  return shares;
}

/*
 * The documents of an End User message as the model reads them: for each, a
 * fixed "[File N]" line, then its name and its text, cut to its share of the
 * budget, in one third-party frame and sanitized, so the file's name never
 * reads as the End User's words; an unreadable document gets its name in the
 * frame and the service's note after it.
 */
export function documentText(
  records: StoredDocumentRecord[],
  bytes: number,
): string {
  const framing = records.reduce((total, record, index) => total + framingBytes(record, index), 0);
  const shares = sharedBudgets(records, Math.max(0, bytes - framing));
  return records.map((record, index) => framedDocument(record, index, cutDocument(record, shares[index] ?? 0))).join("\n\n");
}

/*
 * The bytes the current message's documents may take: what the model's
 * context leaves once everything else of the request is counted, at most
 * 2 MB, scaled down on a retry.
 */
export function documentBudget(
  windowBytes: number,
  usedBytes: number,
  scale: number,
): number {
  return Math.floor(
    Math.min(maxDocumentRequestBytes, Math.max(0, windowBytes - usedBytes)) *
      scale,
  );
}

export function documentsBytes(records: StoredDocumentRecord[]): number {
  return records.reduce((total, record, index) => total + byteLength(recordText(record)) + framingBytes(record, index), 0);
}

/*
 * The bytes each End User message's documents may take in one request. The
 * current message gets its own budget; older messages share, newest first,
 * the room the request leaves once the history and the newer documents are
 * counted. The whole request gives out at most 2 MB of documents.
 */
export function messageBudgets(records: Map<number, StoredDocumentRecord[]>, current: { sequence: number | undefined; bytes: number }, olderRoom: number): Map<number, number> {
  const budgets = new Map<number, number>();
  let left = maxDocumentRequestBytes;
  let room = olderRoom;
  for (const sequence of [...records.keys()].sort((a, b) => b - a)) {
    let given = Math.min(Math.max(0, room), left);
    if (sequence === current.sequence) {
      given = Math.min(current.bytes, left);
    }
    budgets.set(sequence, given);
    const spent = Math.min(given, documentsBytes(records.get(sequence) ?? []));
    left -= spent;
    room -= spent;
  }
  return budgets;
}
