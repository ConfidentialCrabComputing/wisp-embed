/*
 * Fernhill People, in the page's memory: a made-up company with two made-up
 * employees and their leave. Nothing here knows about a model. The functions
 * that change something throw an Error with the reason when they refuse.
 */
import { useSyncExternalStore } from "react";

export interface Person {
  key: string;
  endUserID: string;
  firstName: string;
  fullName: string;
  role: string;
  office: "Berlin" | "Lisbon";
  startedOn: string;
  /* Working days of paid leave per year. */
  allowance: number;
  reports: number;
}

export interface LeaveRequest {
  id: number;
  firstDay: string;
  lastDay: string;
  days: number;
  note: string;
  status: "approved" | "waiting for the manager";
}

export interface Portal {
  person: string;
  requests: Record<string, LeaveRequest[]>;
  policy: string | undefined;
}

export const policyIDs = ["time-off", "remote-work", "expenses", "sick-leave"];
export const probationMonths = 6;

function iso(day: Date): string {
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

/* Dates move with today, so the demo never ages. */
export function dayFromNow(days: number, months = 0): string {
  const day = new Date();
  day.setMonth(day.getMonth() + months);
  day.setDate(day.getDate() + days);
  return iso(day);
}

export const people: Person[] = [
  { key: "lena", endUserID: "fernhill-demo-lena", firstName: "Lena", fullName: "Lena Hoffmann", role: "Junior Product Designer", office: "Berlin", startedOn: dayFromNow(0, -4), allowance: 30, reports: 0 },
  { key: "tomas", endUserID: "fernhill-demo-tomas", firstName: "Tomás", fullName: "Tomás Ribeiro", role: "Engineering Manager", office: "Lisbon", startedOn: dayFromNow(0, -76), allowance: 28, reports: 6 },
];

/* Whole months between two ISO days. */
function monthsBetween(from: string, to: string): number {
  const [fromYear = 0, fromMonth = 0, fromDay = 0] = from.split("-").map(Number);
  const [toYear = 0, toMonth = 0, toDay = 0] = to.split("-").map(Number);
  return (toYear - fromYear) * 12 + toMonth - fromMonth - Number(toDay < fromDay);
}

export function tenureText(person: Person, today = dayFromNow(0)): string {
  const months = monthsBetween(person.startedOn, today);
  if (months < 12) {
    return `${months} months`;
  }
  return `${Math.floor(months / 12)} years and ${months % 12} months`;
}

export function probationEnd(person: Person): string {
  const day = new Date(`${person.startedOn}T12:00:00`);
  day.setMonth(day.getMonth() + probationMonths);
  return iso(day);
}

export function inProbation(person: Person, today = dayFromNow(0)): boolean {
  return today < probationEnd(person);
}

/* What the page's backend puts into the Session Token: the Assistant's prompt names the person through these. */
export function promptVariablesOf(person: Person): Record<string, string> {
  let probation = "probation is finished";
  if (inProbation(person)) {
    probation = `in probation until ${probationEnd(person)}`;
  }
  let team = "has no direct reports";
  if (person.reports > 0) {
    team = `manages a team of ${person.reports}`;
  }
  return { firstName: person.firstName, fullName: person.fullName, role: person.role, office: person.office, startedOn: person.startedOn, tenure: tenureText(person), probation, team };
}

/* Monday to Friday between two ISO days, both included. ponytail: no public holidays; add a calendar per office if the demo needs them. */
export function workingDays(firstDay: string, lastDay: string): number {
  let count = 0;
  const day = new Date(`${firstDay}T12:00:00`);
  const end = new Date(`${lastDay}T12:00:00`);
  while (day <= end) {
    if (day.getDay() !== 0 && day.getDay() !== 6) {
      count += 1;
    }
    day.setDate(day.getDate() + 1);
  }
  return count;
}

function seed(id: number, firstDay: string, lastDay: string, note: string): LeaveRequest {
  return { id, firstDay, lastDay, days: workingDays(firstDay, lastDay), note, status: "approved" };
}

function createPortal(): Portal {
  return {
    person: "lena",
    requests: {
      lena: [seed(1, dayFromNow(-40), dayFromNow(-39), "Moving flat")],
      tomas: [seed(2, dayFromNow(-150), dayFromNow(-137), "Summer with the family"), seed(3, dayFromNow(38), dayFromNow(42), "Porto")],
    },
    policy: undefined,
  };
}

let portal = createPortal();
let nextID = 10;
const listeners = new Set<() => void>();

function update(change: Partial<Portal>): void {
  portal = { ...portal, ...change };
  listeners.forEach((listener) => listener());
}

export function getPortal(): Portal {
  return portal;
}

export function resetPortal(): void {
  nextID = 10;
  update(createPortal());
}

export function usePortal(): Portal {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, getPortal);
}

export function currentPerson(): Person {
  const found = people.find((person) => person.key === portal.person);
  if (!found) {
    throw new Error(`Nobody is signed in as "${portal.person}".`);
  }
  return found;
}

export function signInAs(key: string): void {
  update({ person: key, policy: undefined });
}

export function requestsOf(person: Person): LeaveRequest[] {
  return portal.requests[person.key] ?? [];
}

/* ponytail: one balance with no year boundary; split by calendar year if a request may cross New Year. */
export function balanceOf(person: Person, today = dayFromNow(0)): { allowance: number; taken: number; planned: number; remaining: number } {
  let taken = 0;
  let planned = 0;
  for (const request of requestsOf(person)) {
    if (request.lastDay < today) {
      taken += request.days;
    } else {
      planned += request.days;
    }
  }
  return { allowance: person.allowance, taken, planned, remaining: person.allowance - taken - planned };
}

/* What the assistant reads: the signed-in person's balance and requests. */
export function timeOff(): Record<string, unknown> {
  const person = currentPerson();
  return { today: dayFromNow(0), employee: person.fullName, ...balanceOf(person), requests: requestsOf(person).map(({ firstDay, lastDay, days, note, status }) => ({ firstDay, lastDay, workingDays: days, note, status })) };
}

function knownDay(value: unknown, name: string): string {
  const day = String(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(new Date(`${day}T12:00:00`).getTime())) {
    throw new Error(`"${name}" must be a day written as YYYY-MM-DD.`);
  }
  return day;
}

/* The request as the page would file it, or an Error: bad dates, no working days, not enough balance, or an overlap. */
export function draftRequest(firstValue: unknown, lastValue: unknown): { firstDay: string; lastDay: string; days: number } {
  const firstDay = knownDay(firstValue, "firstDay");
  const lastDay = knownDay(lastValue, "lastDay");
  const person = currentPerson();
  if (firstDay <= dayFromNow(0)) {
    throw new Error("Leave must start after today.");
  }
  if (lastDay < firstDay) {
    throw new Error("The last day is before the first day.");
  }
  if (lastDay > dayFromNow(365)) {
    throw new Error("Leave can be asked for at most a year ahead.");
  }
  const days = workingDays(firstDay, lastDay);
  if (days === 0) {
    throw new Error("These dates hold no working day, so no leave is needed.");
  }
  const { remaining } = balanceOf(person);
  if (days > remaining) {
    throw new Error(`That is ${days} working days, and ${person.firstName} has ${remaining} left.`);
  }
  const clash = requestsOf(person).find((request) => request.firstDay <= lastDay && firstDay <= request.lastDay);
  if (clash) {
    throw new Error(`It overlaps the leave from ${clash.firstDay} to ${clash.lastDay}.`);
  }
  return { firstDay, lastDay, days };
}

export function fileRequest(firstValue: unknown, lastValue: unknown, note: string): Record<string, unknown> {
  const draft = draftRequest(firstValue, lastValue);
  const person = currentPerson();
  const request: LeaveRequest = { id: nextID, ...draft, note: note.trim().slice(0, 60), status: "waiting for the manager" };
  nextID += 1;
  const requests = [...requestsOf(person), request].sort((first, second) => first.firstDay.localeCompare(second.firstDay));
  update({ requests: { ...portal.requests, [person.key]: requests } });
  return { firstDay: request.firstDay, lastDay: request.lastDay, workingDays: request.days, requestStatus: request.status, remaining: balanceOf(person).remaining };
}

export function withdrawRequest(id: number): void {
  const person = currentPerson();
  update({ requests: { ...portal.requests, [person.key]: requestsOf(person).filter((request) => request.id !== id) } });
}

/* Opens a handbook page on screen; undefined closes it. */
export function showPolicy(value: unknown): Record<string, unknown> {
  if (value !== undefined && !policyIDs.includes(String(value))) {
    throw new Error(`The handbook has no page "${String(value)}". Its pages are: ${policyIDs.join(", ")}.`);
  }
  let policy: string | undefined;
  if (value !== undefined) {
    policy = String(value);
  }
  update({ policy });
  return { onScreen: policy ?? "nothing" };
}
