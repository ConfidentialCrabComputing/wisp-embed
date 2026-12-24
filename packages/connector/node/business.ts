import type { Attention, FieldValue, Locale, Proposal, ProposalField, RequestCard } from "../src/contract.js";
import type { OfficeView, Theme } from "../src/office/view.js";
import type { StarterPack } from "../src/pack.js";

export type Cell = string | number | boolean | null | string[];

export interface StoredRecord {
  recordID: string;
  version: number;
  [field: string]: Cell;
}

export type Collections = Record<string, StoredRecord[]>;

export type Write = { collection: string; recordID: string; changes: Record<string, Cell> } | { collection: string; create: { recordID: string; [field: string]: Cell } };

export type Values = Record<string, FieldValue>;
export type Arguments = Record<string, unknown>;

/*
 * A change that nobody approved yet: what the card shows, what it depends on
 * and what approving would write. A card is out of date once a record in
 * reads changed, or only the named fields of it, so that two changes to
 * different parts of one product do not cancel each other.
 */
export interface PreparedChange {
  title: string;
  note?: string;
  fields: ProposalField[];
  about?: Proposal["about"];
  /** The chosen key comes to writes and summary as values.outcome. */
  outcomes?: Proposal["outcomes"];
  /** What the chosen outcome makes of the values. The card, the log, writes and summary all use it. */
  agreed?: (values: Values) => Values;
  total?: Proposal["total"];
  usual?: Proposal["usual"];
  others?: Proposal["others"];
  reads: { collection: string; recordID: string; fields?: string[] }[];
  writes: (values: Values) => Write[];
  summary: (values: Values) => string;
  /** Something left the shop, such as an e-mail, so the change cannot be taken back. */
  final?: boolean | ((values: Values) => boolean);
}

export interface PreparedRequest {
  card: RequestCard;
  writes: (contact: string, requestID: string) => Write[];
  done: string;
  /** A line for the activity log, when it changes something without a person of the staff. */
  news?: string;
}

/** Who asks on the site: the ID of this request, the one sent before it from the same browser, and the language of the panel. */
export interface Asked {
  requestID: string;
  previousID: string;
  locale: Locale;
}

export interface StaffMember {
  staffID: string;
  name: string;
  role: string;
  /** Changes that this person has no right to approve. */
  without?: string[];
}

/** Thrown by a business for a reason that the person and the model may read. */
export class BusinessRefusal extends Error {}

export interface Business {
  key: string;
  name: string;
  theme: Theme;
  staff: StaffMember[];
  pack: StarterPack;
  seed: (today: Date) => Collections;
  reads: Record<string, (data: Collections, args: Arguments) => unknown>;
  changes: Record<string, (data: Collections, args: Arguments) => PreparedChange>;
  publicReads: Record<string, (data: Collections, args: Arguments) => unknown>;
  publicRequests: Record<string, (data: Collections, args: Arguments, asked: Asked) => PreparedRequest>;
  /** Refuses data that must never exist, such as two appointments at one time. It runs after each change and each undo. */
  invariant?: (data: Collections) => void;
  attention: (data: Collections) => Attention[];
  views: (data: Collections) => OfficeView[];
}

export function rows<T extends StoredRecord>(data: Collections, collection: string): T[] {
  return (data[collection] ?? []) as T[];
}

export function text(args: Arguments, name: string): string {
  const found = args[name];
  if (typeof found !== "string") {
    return "";
  }
  return found.trim();
}

/** Reads what a visitor wrote. Text that is too long is refused, never cut: the end of it can be what matters. */
export function written(args: Arguments, name: string, label: string, most: number): string {
  const found = text(args, name);
  if (found.length > most) {
    throw new BusinessRefusal(`${label}: ${most} characters at most. You wrote ${found.length}.`);
  }
  return found;
}

export function find<T extends StoredRecord>(data: Collections, collection: string, recordID: string, missing: string): T {
  const found = rows<T>(data, collection).find((row) => row.recordID === recordID);
  if (!found) {
    throw new BusinessRefusal(missing);
  }
  return found;
}

const amountPattern = /^\d{1,7}(?:[.,]\d{1,2})?$/;

/** Reads an amount. "1,290" is refused, since it means 1290 to some and 1.29 to others. */
export function amountOf(label: string, given: unknown): number {
  const written = String(given ?? "").trim();
  const amount = Number(written.replace(",", "."));
  if (!amountPattern.test(written) || amount <= 0) {
    throw new BusinessRefusal(`${label}: write an amount such as 1290 or 19.90`);
  }
  return amount;
}

/** An amount as a card shows it: 1290, 19.90. */
export function amountText(amount: number): string {
  if (Number.isInteger(amount)) {
    return String(amount);
  }
  return amount.toFixed(2);
}

export function isoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function daysAfter(today: Date, days: number): string {
  return isoDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() + days));
}

export function spokenDate(date: string, options: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "long" }, language = "en-GB"): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString(language, options);
}
