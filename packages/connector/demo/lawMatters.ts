import type { LawArea, LawLetter } from "../src/packs/lawFirm.js";
import type { Tone } from "../src/contract.js";
import { daysAfter, find, isoDate, rows, spokenDate } from "../node/business.js";
import type { Collections, StoredRecord } from "../node/business.js";
import { isWorkingDay } from "./lawLimits.js";

export const firmName = "Ferrand Adeyemi";
export const hourlyRate = 210;
export const vatPercent = 20;
export const paymentDays = 30;

/** What a visitor said with a request, and what the firm made of it. It has the ID of the request. */
export interface Intake extends StoredRecord {
  area: LawArea;
  otherSide: string;
  letter: LawLetter | "";
  receivedOn: string;
  state: "new" | "meeting" | "matter" | "closed";
}

export interface Matter extends StoredRecord {
  client: string;
  contact: string;
  otherSide: string;
  area: LawArea;
  lawyer: string;
  openedOn: string;
  state: "open" | "closed";
}

export interface Deadline extends StoredRecord {
  matterID: string;
  title: string;
  date: string;
  /** How the day was counted, or nothing when the court gave it. */
  rule: string;
  state: "open" | "done";
}

export interface MatterDocument extends StoredRecord {
  matterID: string;
  name: string;
  state: "missing" | "asked" | "received";
  askedOn: string;
}

export interface TimeEntry extends StoredRecord {
  matterID: string;
  date: string;
  minutes: number;
  what: string;
  invoiceID: string;
}

export interface Invoice extends StoredRecord {
  matterID: string;
  net: number;
  total: number;
  sentOn: string;
  dueOn: string;
  remindedOn: string;
  state: "sent" | "paid";
}

export const matters = (data: Collections) => rows<Matter>(data, "matters");
export const openMatters = (data: Collections) => matters(data).filter((matter) => matter.state === "open");
export const matterOf = (data: Collections, matterID: string) => find<Matter>(data, "matters", matterID, "This matter does not exist. Read the matters.");
export const intakeOf = (data: Collections, requestID: string) => rows<Intake>(data, "intakes").find((intake) => intake.recordID === requestID);
export const deadlinesOf = (data: Collections, matterID = "") =>
  rows<Deadline>(data, "deadlines")
    .filter((deadline) => deadline.state === "open" && (matterID === "" || deadline.matterID === matterID))
    .sort((left, right) => left.date.localeCompare(right.date));
export const missingFrom = (data: Collections, matterID: string) => rows<MatterDocument>(data, "documents").filter((entry) => entry.matterID === matterID && entry.state !== "received");
export const unbilledOf = (data: Collections, matterID: string) => rows<TimeEntry>(data, "time").filter((entry) => entry.matterID === matterID && entry.invoiceID === "");
export const unpaid = (data: Collections, matterID = "") => rows<Invoice>(data, "invoices").filter((invoice) => invoice.state === "sent" && (matterID === "" || invoice.matterID === matterID));

export const cents = (amount: number) => Math.round(amount * 100) / 100;
export const worth = (entry: Pick<TimeEntry, "minutes">) => cents((entry.minutes / 60) * hourlyRate);
export const euros = (amount: number) => `€${amount.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const shortDay = (date: string) => spokenDate(date, { weekday: "short", day: "numeric", month: "long" });

export function hoursText(minutes: number): string {
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  if (hours === 0) {
    return `${rest} min`;
  }
  if (rest === 0) {
    return `${hours} h`;
  }
  return `${hours} h ${String(rest).padStart(2, "0")}`;
}

export function daysUntil(date: string): number {
  return Math.round((Date.parse(date) - Date.parse(isoDate(new Date()))) / 86_400_000);
}

export function inDays(date: string): string {
  const days = daysUntil(date);
  if (days < 0) {
    return `${-days} days late`;
  }
  if (days === 0) {
    return "today";
  }
  if (days === 1) {
    return "tomorrow";
  }
  return `in ${days} days`;
}

export function deadlineTone(date: string): Tone {
  const days = daysUntil(date);
  if (days <= 7) {
    return "urgent";
  }
  if (days <= 30) {
    return "warning";
  }
  return "good";
}

const legalForms = new Set(["sas", "sarl", "sci", "sasu", "eurl", "ltd", "company", "the", "les", "bakery", "boulangerie", "restaurant", "mrs", "mr", "ms"]);

function wordsOf(name: string): string[] {
  return name
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\d]+/u)
    .filter((word) => word.length > 2 && !legalForms.has(word));
}

/** same: one name holds every word of the other. near: they share a word, such as a family name. */
function compare(one: string, other: string): "same" | "near" | "apart" {
  const [short = [], long = []] = [wordsOf(one), wordsOf(other)].sort((left, right) => left.length - right.length);
  const shared = short.filter((word) => long.includes(word));
  if (shared.length === 0) {
    return "apart";
  }
  if (shared.length === short.length && (short.length > 1 || long.length === 1)) {
    return "same";
  }
  return "near";
}

export interface NameFound {
  matterID: string;
  name: string;
  as: "client" | "other side";
  match: "same" | "near";
}

/** Where a name stands in the matters of the firm, closed ones too: a former client stays protected. */
export function namesLike(data: Collections, name: string): NameFound[] {
  return matters(data).flatMap((matter) => {
    const sides = [{ name: matter.client, as: "client" as const }, { name: matter.otherSide, as: "other side" as const }];
    return sides.flatMap((side) => {
      const match = compare(name, side.name);
      if (match === "apart") {
        return [];
      }
      return [{ matterID: matter.recordID, ...side, match }];
    });
  });
}

/*
 * A firm never acts against its own client, nor for someone its client is
 * against. blocks says why this person cannot be taken, and near lists the
 * names that only look alike, for a person to check.
 */
export function conflictOf(data: Collections, name: string, otherSide: string): { blocks: string; near: string } {
  const against = namesLike(data, otherSide).filter((found) => found.as === "client");
  const facing = namesLike(data, name).filter((found) => found.as === "other side");
  const line = (found: NameFound) => `${found.name} is the ${found.as} in ${found.matterID}`;
  const found = [...against, ...facing];
  return { blocks: found.filter((entry) => entry.match === "same").map(line).join(". "), near: found.filter((entry) => entry.match === "near").map(line).join(". ") };
}

export function nextNumber(taken: string[], first: number): string {
  const year = String(new Date().getFullYear());
  const used = taken.filter((number) => number.startsWith(year)).map((number) => Number(number.slice(5)));
  return `${year}-${String(Math.max(first - 1, ...used) + 1).padStart(3, "0")}`;
}

function workingDayIn(today: Date, days: number): string {
  let count = days;
  while (!isWorkingDay(daysAfter(today, count))) {
    count += 1;
  }
  return daysAfter(today, count);
}

export function seedMatters(today: Date): Collections {
  const year = today.getFullYear();
  const matter = (number: string, client: string, contact: string, otherSide: string, area: LawArea, lawyer: string, openedOn: number) => ({ recordID: `${year}-${number}`, version: 1, client, contact, otherSide, area, lawyer, openedOn: daysAfter(today, -openedOn), state: "open" });
  const deadline = (number: string, title: string, inDaysFromNow: number, rule = "") => ({ recordID: `deadline-${number}`, version: 1, matterID: `${year}-${number}`, title, date: workingDayIn(today, inDaysFromNow), rule, state: "open" });
  const document = (documentID: string, number: string, name: string, state: string, askedOn = "") => ({ recordID: `document-${documentID}`, version: 1, matterID: `${year}-${number}`, name, state, askedOn });
  const time = (timeID: string, number: string, ago: number, minutes: number, what: string) => ({ recordID: `time-${timeID}`, version: 1, matterID: `${year}-${number}`, date: daysAfter(today, -ago), minutes, what, invoiceID: "" });
  return {
    matters: [
      matter("038", "Inès Carpentier", "ines.carpentier@mail.example", "Voltane SAS", "work", "ferrand", 61),
      matter("041", "Thomas Ravel", "t.ravel@mail.example", "SCI Les Tilleuls", "home", "ferrand", 48),
      matter("044", "Maëlle Quintin", "maelle.q@mail.example", "Adrien Quintin", "family", "adeyemi", 40),
      matter("047", "Lucie Grenier", "lucie.grenier@mail.example", "", "estates", "adeyemi", 33),
      matter("052", "Boulangerie Amsel", "06 39 98 22 17", "Dorian Petit", "work", "ferrand", 12),
      matter("031", "Hugo Blanchet", "h.blanchet@mail.example", "Cité Verte", "home", "ferrand", 120),
    ],
    deadlines: [
      deadline("041", "File our written arguments", 4),
      deadline("038", "Bring the case before the labour court", 17, "Twelve months from the day the letter was received."),
      deadline("044", "Hearing on interim measures", 26),
      deadline("047", "File the estate tax return", 41, "Six months from the death, when it happened in France."),
    ],
    documents: [
      document("1", "038", "Dismissal letter", "received"),
      document("2", "038", "Last twelve payslips", "missing"),
      document("3", "038", "Work contract", "missing"),
      document("4", "041", "Photos of the water damage", "asked", daysAfter(today, -12)),
      document("5", "041", "Insurance report", "missing"),
      document("6", "044", "Tax notice of both spouses", "asked", daysAfter(today, -3)),
      document("7", "047", "Bank statements on the day of the death", "missing"),
    ],
    time: [
      time("1", "038", 9, 45, "First meeting"),
      time("2", "038", 6, 90, "Study of the contract and the dismissal letter"),
      time("3", "041", 5, 150, "Written arguments, first version"),
      time("4", "041", 2, 40, "Call with the client about the water damage"),
      time("5", "044", 4, 60, "Preparation of the hearing"),
      time("6", "052", 3, 30, "Call about the claim of a former employee"),
    ],
    invoices: [
      { recordID: `${year}-116`, version: 1, matterID: `${year}-047`, net: 1050, total: 1260, sentOn: daysAfter(today, -39), dueOn: daysAfter(today, -9), remindedOn: "", state: "sent" },
      { recordID: `${year}-117`, version: 1, matterID: `${year}-044`, net: 420, total: 504, sentOn: daysAfter(today, -14), dueOn: daysAfter(today, 16), remindedOn: "", state: "sent" },
      { recordID: `${year}-109`, version: 1, matterID: `${year}-031`, net: 840, total: 1008, sentOn: daysAfter(today, -70), dueOn: daysAfter(today, -40), remindedOn: "", state: "paid" },
    ],
  };
}
