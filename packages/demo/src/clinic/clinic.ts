/*
 * Juniper Health's patient record, in the page's memory: a made-up clinic with
 * one made-up patient. Nothing here knows about a model. The functions that
 * change something throw an Error with the reason when they refuse.
 */
import { useSyncExternalStore } from "react";

export interface Marker {
  key: string;
  name: string;
  value: number;
  unit: string;
  /* The reference range; a low of 0 reads as "below high". */
  low: number;
  high: number;
}

export interface LabResult {
  id: string;
  name: string;
  takenOn: string;
  orderedBy: string;
  markers: Marker[];
}

export interface Slot {
  id: string;
  doctor: string;
  specialty: string;
  day: string;
  time: string;
}

export interface Appointment {
  slot: Slot;
  reason: string;
}

export interface Highlight {
  marker: string;
  note: string;
}

export interface Clinic {
  resultID: string;
  highlights: Record<string, Highlight[]>;
  appointments: Appointment[];
}

export const patient = { firstName: "Maya", fullName: "Maya Lindqvist", born: "1991" };

/* Dates move with today, so the demo never shows a visit in the past. */
function dayFromNow(days: number): string {
  const day = new Date();
  day.setDate(day.getDate() + days);
  return day.toISOString().slice(0, 10);
}

export const results: LabResult[] = [
  {
    id: "blood-count",
    name: "Blood count and iron",
    takenOn: dayFromNow(-3),
    orderedBy: "Dr. Amara Okafor",
    markers: [
      { key: "hemoglobin", name: "Hemoglobin", value: 11.2, unit: "g/dL", low: 12, high: 15.5 },
      { key: "ferritin", name: "Ferritin", value: 9, unit: "ng/mL", low: 15, high: 150 },
      { key: "mcv", name: "MCV (red cell size)", value: 78, unit: "fL", low: 80, high: 100 },
      { key: "white-cells", name: "White blood cells", value: 6.1, unit: "×10⁹/L", low: 4, high: 11 },
      { key: "platelets", name: "Platelets", value: 252, unit: "×10⁹/L", low: 150, high: 400 },
    ],
  },
  {
    id: "lipids",
    name: "Lipid panel",
    takenOn: dayFromNow(-3),
    orderedBy: "Dr. Amara Okafor",
    markers: [
      { key: "total-cholesterol", name: "Total cholesterol", value: 228, unit: "mg/dL", low: 0, high: 200 },
      { key: "ldl", name: "LDL cholesterol", value: 152, unit: "mg/dL", low: 0, high: 130 },
      { key: "hdl", name: "HDL cholesterol", value: 54, unit: "mg/dL", low: 40, high: 90 },
      { key: "triglycerides", name: "Triglycerides", value: 118, unit: "mg/dL", low: 0, high: 150 },
    ],
  },
  {
    id: "metabolic",
    name: "Sugar, thyroid and vitamin D",
    takenOn: dayFromNow(-41),
    orderedBy: "Dr. Jonas Weber",
    markers: [
      { key: "glucose", name: "Fasting glucose", value: 92, unit: "mg/dL", low: 70, high: 100 },
      { key: "hba1c", name: "HbA1c", value: 5.4, unit: "%", low: 4, high: 5.7 },
      { key: "tsh", name: "TSH (thyroid)", value: 2.1, unit: "mIU/L", low: 0.4, high: 4 },
      { key: "vitamin-d", name: "Vitamin D", value: 19, unit: "ng/mL", low: 30, high: 100 },
    ],
  },
];

const doctors = [
  { doctor: "Dr. Amara Okafor", specialty: "General practice" },
  { doctor: "Dr. Jonas Weber", specialty: "Endocrinology" },
  { doctor: "Dr. Lucía Ferrer", specialty: "Cardiology" },
  { doctor: "Dr. Henrik Sato", specialty: "Dermatology" },
];

export const specialties = doctors.map((entry) => entry.specialty);

/* Three slots per doctor over the coming days. */
export const slots: Slot[] = doctors.flatMap((entry, index) =>
  [
    [1 + index, "09:20"],
    [2 + index, "14:40"],
    [5 + index, "11:00"],
  ].map(([days, time]) => ({ ...entry, id: `${entry.specialty.slice(0, 4).toLowerCase()}-${String(days)}-${String(time).replace(":", "")}`, day: dayFromNow(Number(days)), time: String(time) })),
);

function createClinic(): Clinic {
  return { resultID: "blood-count", highlights: {}, appointments: [] };
}

let clinic = createClinic();
const listeners = new Set<() => void>();

function update(change: Partial<Clinic>): void {
  clinic = { ...clinic, ...change };
  listeners.forEach((listener) => listener());
}

export function getClinic(): Clinic {
  return clinic;
}

export function resetClinic(): void {
  update(createClinic());
}

export function useClinic(): Clinic {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, getClinic);
}

export function flagOf(marker: Marker): "low" | "high" | "normal" {
  if (marker.value < marker.low) {
    return "low";
  }
  if (marker.value > marker.high) {
    return "high";
  }
  return "normal";
}

export function rangeText(marker: Marker): string {
  if (marker.low === 0) {
    return `below ${marker.high}`;
  }
  return `${marker.low}–${marker.high}`;
}

/* The result with that id, or an Error that lists the real ones. */
export function knownResult(value: unknown): LabResult {
  const found = results.find((result) => result.id === value);
  if (!found) {
    throw new Error(`There is no result "${String(value)}". The results are: ${results.map((result) => result.id).join(", ")}.`);
  }
  return found;
}

function detail(result: LabResult): Record<string, unknown> {
  return {
    id: result.id,
    name: result.name,
    takenOn: result.takenOn,
    orderedBy: result.orderedBy,
    markers: result.markers.map((marker) => ({ key: marker.key, name: marker.name, value: marker.value, unit: marker.unit, referenceRange: rangeText(marker), flag: flagOf(marker) })),
  };
}

function appointmentText(appointment: Appointment): Record<string, string> {
  const { slot } = appointment;
  return { doctor: slot.doctor, specialty: slot.specialty, day: slot.day, time: slot.time, reason: appointment.reason };
}

/* What the assistant reads: the list of results, one of them in full (the open one by default), and the booked visits. */
export function records(resultID?: unknown): Record<string, unknown> {
  let result = knownResult(clinic.resultID);
  if (resultID !== undefined) {
    result = knownResult(resultID);
  }
  return {
    today: dayFromNow(0),
    onScreen: clinic.resultID,
    results: results.map((entry) => ({ id: entry.id, name: entry.name, takenOn: entry.takenOn, outOfRange: entry.markers.filter((marker) => flagOf(marker) !== "normal").length })),
    result: detail(result),
    appointments: clinic.appointments.map(appointmentText),
  };
}

/* The open result as a Contextual Update. */
export function resultContext(result: LabResult): string {
  const lines = result.markers.map((marker) => `- ${marker.name} (key "${marker.key}"): ${marker.value} ${marker.unit}, reference ${rangeText(marker)}, ${flagOf(marker)}`);
  return `The patient ${patient.fullName} has this lab result open on the page.\nResult "${result.id}": ${result.name}, taken ${result.takenOn}, ordered by ${result.orderedBy}.\n${lines.join("\n")}`;
}

export function showResult(resultID: unknown): Record<string, unknown> {
  const result = knownResult(resultID);
  update({ resultID: result.id });
  return { onScreen: result.id, name: result.name };
}

/* Marks markers of a result with a short note each, and opens that result. Replaces the marks made before on it. */
export function highlightMarkers(resultID: unknown, highlights: Highlight[]): Record<string, unknown> {
  const result = knownResult(resultID);
  if (highlights.length < 1 || highlights.length > 5) {
    throw new Error("Highlight between 1 and 5 markers.");
  }
  for (const highlight of highlights) {
    if (!result.markers.some((marker) => marker.key === highlight.marker)) {
      throw new Error(`"${result.id}" has no marker "${highlight.marker}". Its markers are: ${result.markers.map((marker) => marker.key).join(", ")}.`);
    }
  }
  update({ resultID: result.id, highlights: { ...clinic.highlights, [result.id]: highlights } });
  return { onScreen: result.id, highlighted: highlights.map((highlight) => highlight.marker) };
}

export function clearHighlights(): void {
  update({ highlights: {} });
}

function taken(slot: Slot): boolean {
  return clinic.appointments.some((appointment) => appointment.slot.id === slot.id);
}

export function freeSlots(specialty?: unknown): Record<string, unknown> {
  if (specialty !== undefined && !specialties.includes(String(specialty))) {
    throw new Error(`Juniper Health has no "${String(specialty)}". The specialties are: ${specialties.join(", ")}.`);
  }
  const free = slots.filter((slot) => !taken(slot) && (specialty === undefined || slot.specialty === specialty));
  return { today: dayFromNow(0), slots: free };
}

/* The slot a visit can be booked into, or an Error: unknown or already taken. */
export function bookableSlot(slotID: unknown): Slot {
  const slot = slots.find((candidate) => candidate.id === slotID);
  if (!slot) {
    throw new Error(`There is no slot "${String(slotID)}". Call findSlots for the free ones.`);
  }
  if (taken(slot)) {
    throw new Error(`The slot "${slot.id}" is already booked by this patient.`);
  }
  return slot;
}

export function bookAppointment(slotID: unknown, reason: string): Record<string, string> {
  const slot = bookableSlot(slotID);
  if (reason.trim() === "") {
    throw new Error("A visit needs a reason in a few words.");
  }
  const appointment = { slot, reason: reason.trim().slice(0, 80) };
  update({ appointments: [...clinic.appointments, appointment].sort((first, second) => `${first.slot.day}${first.slot.time}`.localeCompare(`${second.slot.day}${second.slot.time}`)) });
  return appointmentText(appointment);
}

export function cancelAppointment(slotID: string): void {
  update({ appointments: clinic.appointments.filter((appointment) => appointment.slot.id !== slotID) });
}
