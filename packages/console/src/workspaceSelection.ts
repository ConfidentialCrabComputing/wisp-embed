import { toDraft } from "./assistantForm.js";
import type { Assistant, Draft, FieldErrors } from "./assistantForm.js";

export interface Selection {
  assistant: Assistant | undefined;
  draft: Draft;
  pristine: Draft;
  errors: FieldErrors;
}

export function withDraft(selection: Selection, draft: Draft): Selection {
  const sameTools = draft.clientTools.length === selection.draft.clientTools.length;
  const kept = Object.entries(selection.errors).filter(([field]) => {
    if (field.startsWith("clientTools.")) {
      return sameTools;
    }
    return draft[field as keyof Draft] === selection.draft[field as keyof Draft];
  });
  if (kept.length === Object.keys(selection.errors).length) {
    return { ...selection, draft };
  }
  return { ...selection, draft, errors: Object.fromEntries(kept) };
}

/*
 * Takes the version that adding a site address just saved from the open one.
 * An edited draft keeps its edits and gets the address, so a later save does
 * not take it away again.
 */
export function withAddedOrigin(selection: Selection, newer: Assistant, origin: string): Selection {
  if (selection.assistant?.assistantID !== newer.assistantID) {
    return selection;
  }
  const pristine = toDraft(newer.document);
  if (isUnchanged(selection)) {
    return { assistant: newer, draft: pristine, pristine, errors: {} };
  }
  const addresses = selection.draft.allowedOrigins.split("\n").filter((line) => line.trim() !== "" && line.trim() !== origin);
  return { ...selection, assistant: newer, pristine, draft: { ...selection.draft, allowedOrigins: [...addresses, origin].join("\n") } };
}

/*
 * Shows the version a public access change returned, only while its
 * Assistant is still the one open. A draft without edits takes that version.
 * An edited draft stays, and takes that version as its base only when public
 * access is the one difference, so a save still meets the change of another
 * Member.
 */
export function withPublicAccessOf(selection: Selection, newer: Assistant): Selection {
  const opened = selection.assistant;
  if (!opened || opened.assistantID !== newer.assistantID) {
    return selection;
  }
  if (isUnchanged(selection)) {
    const draft = toDraft(newer.document);
    return { assistant: newer, draft, pristine: draft, errors: {} };
  }
  const document = { ...opened.document, publicAccess: newer.document.publicAccess };
  if (JSON.stringify(document) === JSON.stringify(newer.document)) {
    return { ...selection, assistant: newer };
  }
  return { ...selection, assistant: { ...opened, document } };
}

export function isUnchanged(selection: Selection | undefined): boolean {
  if (!selection) {
    return true;
  }
  return JSON.stringify(selection.draft) === JSON.stringify(selection.pristine);
}

export function discardQuestion(selection: Selection): string {
  const name = selection.assistant?.document.name ?? "the new Assistant";
  return `Discard the unsaved changes to ${name}?`;
}

export function mayReplace(selection: Selection | undefined): boolean {
  if (!selection || isUnchanged(selection)) {
    return true;
  }
  return window.confirm(discardQuestion(selection));
}

/*
 * The newer version of the open Assistant in a list read again, when the
 * open Assistant has no unsaved change. Otherwise nothing replaces it.
 */
export function freshAssistant(
  selection: Selection | undefined,
  assistants: Assistant[],
): Assistant | undefined {
  const shown = selection?.assistant;
  if (!shown || !isUnchanged(selection)) {
    return undefined;
  }
  const fresh = assistants.find(
    (assistant) => assistant.assistantID === shown.assistantID,
  );
  if (fresh?.updatedAt === shown.updatedAt) {
    return undefined;
  }
  return fresh;
}
