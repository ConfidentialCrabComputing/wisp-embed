import { lawLetters } from "../src/packs/lawFirm.js";
import type { LawLetter } from "../src/packs/lawFirm.js";
import { BusinessRefusal, daysAfter, isoDate, spokenDate } from "../node/business.js";

interface Limit {
  /** What a person can still do until the last day. */
  what: string;
  months?: number;
  days?: number;
  /** A last day that falls on a day off moves to the next working day. The law says so for a court, not for every limit. */
  moves: boolean;
  rule: string;
}

export interface Count {
  letter: LawLetter;
  what: string;
  rule: string;
  receivedOn: string;
  lastDay: string;
  lastDayText: string;
  daysLeft: number;
  daysInAll: number;
  passed: boolean;
}

export const limits: Record<LawLetter, Limit> = {
  dismissal: { what: "contest a dismissal before the labour court", months: 12, moves: false, rule: "Twelve months from the day the letter was received." },
  judgment: { what: "appeal against a judgment", months: 1, moves: true, rule: "One month from the day it was officially delivered. A last day on a weekend or a holiday moves to the next working day." },
  homePurchase: { what: "withdraw from buying a home", days: 10, moves: true, rule: "Ten days, counted from the day after the letter was first presented. A last day on a weekend or a holiday moves to the next working day." },
  hiddenDefect: { what: "act on a hidden defect", months: 24, moves: false, rule: "Two years from the day the defect was found." },
  death: { what: "file the estate tax return", months: 6, moves: false, rule: "Six months from the death, when it happened in France." },
};

const holidays = ["01-01", "05-01", "05-08", "07-14", "08-15", "11-01", "11-11", "12-25"];
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const middayOf = (date: string) => new Date(`${date}T12:00:00`);
const daysBetween = (from: string, to: string) => Math.round((middayOf(to).getTime() - middayOf(from).getTime()) / 86_400_000);

export function isWorkingDay(date: string): boolean {
  const weekday = middayOf(date).getDay();
  return weekday !== 0 && weekday !== 6 && !holidays.includes(date.slice(5));
}

/** The same day some months later, or the last day of that month when it is shorter. */
function monthsAfter(date: string, months: number): string {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  const lastOfMonth = new Date(year, month + months, 0);
  return isoDate(new Date(lastOfMonth.getFullYear(), lastOfMonth.getMonth(), Math.min(day, lastOfMonth.getDate())));
}

export function isLetter(value: unknown): value is LawLetter {
  return typeof value === "string" && Object.hasOwn(lawLetters, value);
}

/*
 * Counts the last day to act. The site, both Assistants and the back office
 * all call this, so that nobody ever gets two dates for one letter. Movable
 * holidays such as Easter Monday are left out: the date is then too early,
 * never too late.
 */
export function countFrom(letter: LawLetter, receivedOn: string, today = isoDate(new Date())): Count {
  if (!dayPattern.test(receivedOn) || Number.isNaN(middayOf(receivedOn).getTime())) {
    throw new BusinessRefusal("Give the day as 2026-12-03.");
  }
  if (receivedOn > today) {
    throw new BusinessRefusal("This day is still to come. Ask for the day it really happened.");
  }
  const { what, months, days = 0, moves, rule } = limits[letter];
  let lastDay = daysAfter(middayOf(receivedOn), days);
  if (months !== undefined) {
    lastDay = monthsAfter(receivedOn, months);
  }
  while (moves && !isWorkingDay(lastDay)) {
    lastDay = daysAfter(middayOf(lastDay), 1);
  }
  const daysLeft = daysBetween(today, lastDay);
  return { letter, what, rule, receivedOn, lastDay, lastDayText: spokenDate(lastDay, { weekday: "long", day: "numeric", month: "long", year: "numeric" }), daysLeft, daysInAll: daysBetween(receivedOn, lastDay), passed: daysLeft < 0 };
}
