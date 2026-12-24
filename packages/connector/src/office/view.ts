import type { Attention, LogEntry, Tone } from "../contract.js";

/** The address of a picture: a name of the example site, or a full address when it comes from another system. */
export function pictureAddress(picture: string): string {
  if (picture.includes("/")) {
    return picture;
  }
  return `/photos/${picture}.jpg`;
}

export interface ViewAction {
  label: string;
  tool: string;
  arguments: Record<string, unknown>;
  /** Why this person cannot do it. The button shows it and does nothing. */
  cannot?: string;
  /** Asks the Assistant this instead of preparing a change. */
  ask?: string;
  /** Opens another view instead of preparing a change. */
  show?: { view: string; group: string };
}

export interface ViewCell {
  text: string;
  detail?: string;
  tone?: Tone;
  picture?: string;
  level?: number;
}

export interface TableRow {
  recordID: string;
  cells: ViewCell[];
  actions: ViewAction[];
}

export interface TableView {
  kind: "table";
  key: string;
  label: string;
  intro: string;
  columns: string[];
  rows: TableRow[];
  /** The same table for several things, one at a time, such as one wedding after the other. rows is then empty. */
  groups?: { key: string; label: string; rows: TableRow[]; actions?: ViewAction[] }[];
  actions?: ViewAction[];
  empty: string;
}

export interface BoardView {
  kind: "board";
  key: string;
  label: string;
  intro: string;
  lanes: { label: string; empty: string; actions?: ViewAction[]; cards: { recordID: string; title: string; body: string; meta: string; tone?: Tone; picture?: string; actions: ViewAction[] }[] }[];
}

export interface CalendarView {
  kind: "calendar";
  key: string;
  label: string;
  intro: string;
  hours: { first: number; last: number };
  /** add is a new appointment with that person on that day. */
  days: { date: string; label: string; closed?: string; columns: { label: string; add: ViewAction; entries: { recordID: string; start: string; minutes: number; title: string; detail: string; tone?: Tone; actions: ViewAction[] }[] }[] }[];
}

export type OfficeView = TableView | BoardView | CalendarView;

export interface Theme {
  ink: string;
  paper: string;
  panel: string;
  accent: string;
  onAccent: string;
  line: string;
  font: string;
  titleFont: string;
}

export interface OfficeState {
  business: { key: string; name: string; theme: Theme; siteURL: string };
  staff: { staffID: string; name: string; role: string };
  /** The other system that holds the same data, when there is one. */
  shared?: { name: string; connected: boolean };
  views: OfficeView[];
  attention: Attention[];
  log: LogEntry[];
}
