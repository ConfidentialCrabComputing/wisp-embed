import { formatNames } from "@usewisp/embed-protocol/themes";
import type { FormatName } from "@usewisp/embed-protocol/themes";
import type { Locale } from "./locale.js";
import { toolViewOf } from "./toolView.js";
import type { ToolView } from "./toolView.js";

export const bridgeVersion = 1;
export const maxDraftCharacters = 4000;
const maxFields = 30;
const maxFieldCharacters = 500;
const maxTitleCharacters = 200;
/** The tallest that a panel can ask the loader to make its frame, in pixels. */
export const maxFrameHeight = 760;
export const maxPageCharacters = 20_000;
const maxProductCharacters = 4000;

export type Position = "bottomRight" | "bottomLeft";
export type ContextFields = Record<string, string>;

export interface Overrides {
  locale?: Locale;
  color?: string;
  format?: FormatName;
}

export interface LauncherAppearance {
  color: string;
  position: Position;
  radius: number;
}

export interface PageSnapshot {
  title: string;
  path: string;
  description: string;
  products: string;
  text: string;
}

/** One line of a card. With editable, the End User can change it, and name is the argument it stands for. */
export interface ToolCardRow {
  label: string;
  value: string;
  name?: string;
  editable?: boolean;
  long?: boolean;
}

/** What a site tool shows in the panel before the End User agrees to it. receipt is its title once it is done. */
export interface ToolCardContent {
  title: string;
  rows: ToolCardRow[];
  confirm: string;
  contact?: { label: string; required: boolean };
  receipt?: string;
}

export type ToolEdits = Record<string, string>;

export type LoaderMessage =
  | { kind: "tools"; names: string[] }
  | { kind: "toolCard"; requestID: number; card: ToolCardContent }
  | { kind: "toolResult"; requestID: number; ok: boolean; text: string; view?: ToolView }
  | { kind: "visibility"; open: boolean; focus: boolean; title: string; sheet: boolean }
  | { kind: "draft"; text: string }
  | { kind: "ask"; question: number }
  | { kind: "questions"; questions: string[] | null }
  | { kind: "page"; requestID: number; page: PageSnapshot | null; fields: ContextFields };

export type PanelMessage =
  | { kind: "tool"; requestID: number; name: string; text: string }
  | { kind: "toolConfirm"; requestID: number; contact: string; edits: ToolEdits }
  | { kind: "toolStop"; requestID: number }
  | { kind: "busy"; busy: boolean; said: string }
  | { kind: "ready"; appearance: LauncherAppearance }
  | { kind: "size"; height: number; tall: boolean }
  | { kind: "close" }
  | { kind: "readPage"; requestID: number; selector: string; withText: boolean }
  | { kind: "stage"; ok: boolean; code: string };

export interface Hello {
  wisp: number;
  kind: "hello";
  challenge: string;
}

export interface Connect {
  wisp: number;
  kind: "connect";
  challenge: string;
  overrides: Overrides;
}

export const maxToolText = 24_000;
const maxTools = 32;
export const maxSaid = 160;
const maxContact = 200;
const maxRows = 8;
export const maxRowCharacters = 2000;
const maxQuestions = 4;
const maxQuestionCharacters = 120;

type Shape = Record<string, unknown>;

function isShape(value: unknown): value is Shape {
  return typeof value === "object" && value !== null;
}

function isText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length <= maximum;
}

export function isPosition(value: unknown): value is Position {
  return value === "bottomRight" || value === "bottomLeft";
}

export function isPanelFormat(value: unknown): value is FormatName {
  return formatNames.some((name) => name === value);
}

export function boundedFields(value: unknown): ContextFields {
  if (!isShape(value)) {
    return {};
  }
  const fields: ContextFields = {};
  for (const [name, field] of Object.entries(value).slice(0, maxFields)) {
    if (["string", "number", "boolean"].includes(typeof field)) {
      fields[name.slice(0, 60)] = String(field).slice(0, maxFieldCharacters);
    }
  }
  return fields;
}

function pageOf(value: unknown): PageSnapshot | null {
  if (!isShape(value) || !isText(value.title, maxTitleCharacters) || !isText(value.path, 500) || !isText(value.description, 500) || !isText(value.products, maxProductCharacters) || !isText(value.text, maxPageCharacters)) {
    return null;
  }
  const { title, path, description, products, text } = value;
  return { title, path, description, products, text };
}

export function pageSnapshot(page: PageSnapshot): PageSnapshot {
  return {
    title: page.title.slice(0, maxTitleCharacters),
    path: page.path.slice(0, 500),
    description: page.description.slice(0, 500),
    products: page.products.slice(0, maxProductCharacters),
    text: page.text.slice(0, maxPageCharacters),
  };
}

const toolName = /^[A-Za-z0-9_-]{1,64}$/;

export function isToolName(value: unknown): value is string {
  return typeof value === "string" && toolName.test(value);
}

const argumentName = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

function isArgumentName(value: unknown): value is string {
  return typeof value === "string" && argumentName.test(value) && !(value in {});
}

function rowOf(value: unknown): ToolCardRow[] {
  if (!isShape(value)) {
    return [];
  }
  const row: ToolCardRow = { label: String(value.label ?? "").slice(0, 60), value: String(value.value ?? "").slice(0, maxRowCharacters) };
  if (value.editable === true && isArgumentName(value.name)) {
    Object.assign(row, { name: value.name, editable: true });
  }
  if (value.long === true) {
    row.long = true;
  }
  return [row];
}

function editsOf(value: unknown): ToolEdits | undefined {
  const edits = Object.entries(value ?? {});
  if (edits.length > maxRows || !edits.every(([name, edit]) => isArgumentName(name) && isText(edit, maxRowCharacters))) {
    return undefined;
  }
  return Object.fromEntries(edits) as ToolEdits;
}

/** The questions a page suggests: 4 at most, each on one line; undefined when it gives no list. */
export function questionsOf(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const questions = value.filter((question) => typeof question === "string").map((question) => question.replaceAll(/\s+/g, " ").trim());
  return [...new Set(questions)].filter((question) => question !== "" && question.length <= maxQuestionCharacters).slice(0, maxQuestions);
}

/** The card of a site, cut to what the panel can show; undefined when it is not one. */
export function toolCardOf(value: unknown): ToolCardContent | undefined {
  if (!isShape(value) || typeof value.title !== "string" || typeof value.confirm !== "string" || !Array.isArray(value.rows)) {
    return undefined;
  }
  const card: ToolCardContent = { title: value.title.slice(0, 160), confirm: value.confirm.slice(0, 60), rows: value.rows.slice(0, maxRows).flatMap(rowOf) };
  if (isShape(value.contact)) {
    card.contact = { label: String(value.contact.label ?? "").slice(0, 80), required: value.contact.required === true };
  }
  if (typeof value.receipt === "string" && value.receipt.trim() !== "") {
    card.receipt = value.receipt.slice(0, 160);
  }
  return card;
}

export function parseLoaderMessage(value: unknown): LoaderMessage | undefined {
  if (!isShape(value)) {
    return undefined;
  }
  if (value.kind === "visibility" && typeof value.open === "boolean" && typeof value.focus === "boolean" && isText(value.title, maxTitleCharacters) && typeof value.sheet === "boolean") {
    return { kind: "visibility", open: value.open, focus: value.focus, title: value.title, sheet: value.sheet };
  }
  if (value.kind === "tools" && Array.isArray(value.names)) {
    return { kind: "tools", names: value.names.filter(isToolName).slice(0, maxTools) };
  }
  if (value.kind === "toolCard" && typeof value.requestID === "number") {
    const card = toolCardOf(value.card);
    return card && { kind: "toolCard", requestID: value.requestID, card };
  }
  if (value.kind === "toolResult" && typeof value.requestID === "number" && typeof value.ok === "boolean" && isText(value.text, maxToolText)) {
    return { kind: "toolResult", requestID: value.requestID, ok: value.ok, text: value.text, view: toolViewOf(value.view) };
  }
  if (value.kind === "draft" && isText(value.text, maxDraftCharacters)) {
    return { kind: "draft", text: value.text };
  }
  if (value.kind === "ask" && typeof value.question === "number") {
    return { kind: "ask", question: value.question };
  }
  if (value.kind === "questions") {
    return { kind: "questions", questions: questionsOf(value.questions) ?? null };
  }
  if (value.kind === "page" && typeof value.requestID === "number") {
    return { kind: "page", requestID: value.requestID, page: pageOf(value.page), fields: boundedFields(value.fields) };
  }
  return undefined;
}

export function parsePanelMessage(value: unknown): PanelMessage | undefined {
  if (!isShape(value)) {
    return undefined;
  }
  if (value.kind === "close") {
    return { kind: "close" };
  }
  if (value.kind === "size" && typeof value.height === "number" && Number.isFinite(value.height) && typeof value.tall === "boolean") {
    return { kind: "size", height: value.height, tall: value.tall };
  }
  if (value.kind === "tool" && typeof value.requestID === "number" && isToolName(value.name) && isText(value.text, maxToolText)) {
    return { kind: "tool", requestID: value.requestID, name: value.name, text: value.text };
  }
  if (value.kind === "toolConfirm" && typeof value.requestID === "number" && isText(value.contact, maxContact)) {
    const edits = editsOf(value.edits);
    return edits && { kind: "toolConfirm", requestID: value.requestID, contact: value.contact, edits };
  }
  if (value.kind === "busy" && typeof value.busy === "boolean" && isText(value.said, maxSaid)) {
    return { kind: "busy", busy: value.busy, said: value.said };
  }
  if (value.kind === "toolStop" && typeof value.requestID === "number") {
    return { kind: "toolStop", requestID: value.requestID };
  }
  if (value.kind === "stage" && typeof value.ok === "boolean" && isText(value.code, 60)) {
    return { kind: "stage", ok: value.ok, code: value.code };
  }
  if (value.kind === "readPage" && typeof value.requestID === "number" && isText(value.selector, 200) && typeof value.withText === "boolean") {
    return { kind: "readPage", requestID: value.requestID, selector: value.selector, withText: value.withText };
  }
  if (value.kind === "ready" && isShape(value.appearance)) {
    const { color, position, radius } = value.appearance;
    if (isText(color, 7) && isPosition(position) && typeof radius === "number" && radius >= 0 && radius <= 40) {
      return { kind: "ready", appearance: { color, position, radius } };
    }
  }
  return undefined;
}

export function isHello(value: unknown): value is Hello {
  return isShape(value) && value.kind === "hello" && typeof value.wisp === "number" && isText(value.challenge, 64);
}

export function isConnect(value: unknown, challenge: string): value is Connect {
  return isShape(value) && value.kind === "connect" && value.wisp === bridgeVersion && value.challenge === challenge && isShape(value.overrides);
}
