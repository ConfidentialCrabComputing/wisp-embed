import type { DictationResult } from "@usewisp/embed-sdk/dictation";

export type DictatedText = Extract<DictationResult, { kind: "text" }>;

export interface DraftBase {
  text: string;
  warning?: string;
}

export interface DraftUpdate {
  text: string;
  warning?: string;
  problem?: string;
}

const encoder = new TextEncoder();

function prefixOf(base: string): string {
  if (base === "" || /\s$/.test(base)) {
    return base;
  }
  return `${base} `;
}

function cutToBytes(text: string, bytes: number): string {
  let used = 0;
  let end = 0;
  for (const character of text) {
    used += encoder.encode(character).byteLength;
    if (used > bytes) {
      break;
    }
    end += character.length;
  }
  return text.slice(0, end);
}

export function roomBytesLeft(base: string, maxBytes: number): number {
  return Math.max(0, maxBytes - encoder.encode(prefixOf(base)).byteLength);
}

export function withDictated(base: string, dictated: string): string {
  if (!dictated) {
    return base;
  }
  return prefixOf(base) + dictated;
}

/*
 * The draft after a dictation that started on `base`: the dictated text
 * goes after it, cut to the UTF-8 room left. The warning, which keeps Send
 * off, is the dictation's own when its text is not confirmed or was cut,
 * and otherwise stays the warning of the base.
 */
export function draftAfterDictation(base: DraftBase, result: DictatedText, maxBytes: number): DraftUpdate {
  const dictated = cutToBytes(result.text, roomBytesLeft(base.text, maxBytes));
  const text = withDictated(base.text, dictated);
  if (result.reason && !result.text) {
    return { text, warning: base.warning, problem: "The live transcript stopped before any text. Dictate again." };
  }
  if (result.reason) {
    return { text, warning: "The live transcript stopped before the end. Check the text, then dictate the rest again." };
  }
  if (!result.confirmed || dictated !== result.text) {
    return { text, warning: "The transcript reached the message limit. Check the text before you send it." };
  }
  return { text, warning: base.warning };
}
