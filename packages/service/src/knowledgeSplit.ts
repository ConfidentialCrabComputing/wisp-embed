import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import type { Section } from "./knowledgeText.js";

export interface Passage {
  headingPath: string[];
  text: string;
}

export interface PassageBudget {
  measure: (text: string) => number;
  maxTokens: number;
  maxCharacters: number;
  targetWords: number;
}

interface PieceLimits {
  window: number;
  available: number;
  tokens: (text: string) => number;
}

interface Unit {
  text: string;
  opensParagraph: boolean;
}

const headingShare = 4;
const shrink = 0.95;
const paragraphJoiner = "\n\n";
const wordJoiner = " ";
const sentenceEnd = /[.!?](?=\s)|[。！？]/g;

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export function embeddedText(passage: Passage): string {
  if (passage.headingPath.length === 0) {
    return passage.text;
  }
  return `${passage.headingPath.join(" > ")}\n${passage.text}`;
}

function fits(text: string, limits: PieceLimits): boolean {
  return text.length <= limits.window && limits.tokens(text) <= limits.available;
}

export function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function shrunk(length: number, used: number, limits: PieceLimits): number {
  return Math.floor((length * limits.available * shrink) / Math.max(1, used));
}

function longestPrefix(text: string, limits: PieceLimits): string {
  let length = Math.min(text.length, limits.window);
  let used = limits.tokens(text.slice(0, length));
  while (length > 1 && used > limits.available) {
    length = Math.max(1, Math.min(length - 1, shrunk(length, used, limits)));
    used = limits.tokens(text.slice(0, length));
  }
  if (length < text.length && isHighSurrogate(text.charCodeAt(length - 1))) {
    length = Math.max(1, length - 1);
    if (isHighSurrogate(text.charCodeAt(length - 1))) {
      length += 1;
    }
  }
  return text.slice(0, length);
}

export function fittingPrefix(text: string, window: number, available: number, tokens: (text: string) => number): string {
  const limits: PieceLimits = { window, available, tokens };
  if (fits(text, limits)) {
    return text;
  }
  return longestPrefix(text, limits);
}

function boundaryPrefix(text: string, size: number): string {
  if (size >= text.length) {
    return text;
  }
  const window = text.slice(0, size + 1);
  let end = 0;
  for (const match of window.matchAll(sentenceEnd)) {
    if (match.index < size) {
      end = match.index + 1;
    }
  }
  if (end > size / 2) {
    return text.slice(0, end);
  }
  const space = window.lastIndexOf(" ", size);
  if (space > 0) {
    return text.slice(0, space);
  }
  return "";
}

/*
 * The first piece of a text too long for one passage: the longest stretch
 * within the window that ends at a sentence in its second half, else at a
 * space, shrunk in proportion to its measured tokens until it fits; a
 * stretch without either is cut at a prefix found the same way, never
 * between the halves of a surrogate pair. A few measurements a piece.
 */
function firstPiece(text: string, limits: PieceLimits): string {
  let candidate = boundaryPrefix(text, limits.window);
  while (candidate.length > 0) {
    const used = limits.tokens(candidate);
    if (candidate.length <= limits.window && used <= limits.available) {
      return candidate;
    }
    candidate = boundaryPrefix(text, Math.min(shrunk(candidate.length, used, limits), candidate.length - 1));
  }
  return longestPrefix(text, limits);
}

function boundedHeadingPath(headingPath: string[], budget: PassageBudget, ownTokens: (text: string) => number, available: number): string[] {
  const limits: PieceLimits = { window: budget.maxCharacters / headingShare, available: available / headingShare, tokens: ownTokens };
  if (fits(headingPath.join(" > "), limits)) {
    return headingPath;
  }
  return [longestPrefix(headingPath.at(-1) ?? "", limits)];
}

function separatorOf(unit: Unit): string {
  if (unit.opensParagraph) {
    return paragraphJoiner;
  }
  return wordJoiner;
}

function joined(units: Unit[]): string {
  return units
    .map((unit, index) => {
      if (index === 0) {
        return unit.text;
      }
      return `${separatorOf(unit)}${unit.text}`;
    })
    .join("");
}

/*
 * Splits one section into passages that never leave it, stopping once more
 * than `limit` exist. Paragraphs are taken in order with a cursor and packed
 * toward targetWords within the character budget, joined by a blank line;
 * then each passage's embedded text (heading line, text, and whatever measure
 * adds) is measured whole: one over maxTokens gives back its last paragraphs
 * in proportion, and a paragraph that cannot fit gives its first piece and
 * puts the rest back, joined by spaces later. Lengths are checked before any
 * word count or measurement, and the event loop runs after every passage.
 */
async function sectionPassages(section: Section, budget: PassageBudget, ownTokens: (text: string) => number, available: number, limit: number): Promise<Passage[]> {
  const headingPath = boundedHeadingPath(section.headingPath, budget, ownTokens, available);
  const headingText = embeddedText({ headingPath, text: "" });
  const limits: PieceLimits = { window: budget.maxCharacters - headingText.length, available: budget.maxTokens, tokens: (text) => budget.measure(`${headingText}${text}`) };
  const returned: Unit[] = [];
  let next = 0;
  const take = (): Unit | undefined => {
    const back = returned.pop();
    if (back) {
      return back;
    }
    const text = section.paragraphs[next];
    next += 1;
    if (text === undefined) {
      return undefined;
    }
    return { text, opensParagraph: true };
  };
  const giveBack = (units: Unit[]) => {
    for (let index = units.length - 1; index >= 0; index -= 1) {
      returned.push(units[index] as Unit);
    }
  };
  const passages: Passage[] = [];
  let unit = take();
  while (unit && passages.length <= limit) {
    const current = [unit];
    let length = unit.text.length;
    let words = 0;
    let following: Unit | undefined;
    if (length <= limits.window) {
      words = wordCount(unit.text);
      following = take();
    }
    while (following) {
      const addedLength = length + separatorOf(following).length + following.text.length;
      if (addedLength > limits.window) {
        giveBack([following]);
        break;
      }
      const addedWords = words + wordCount(following.text);
      if (addedWords > budget.targetWords) {
        giveBack([following]);
        break;
      }
      current.push(following);
      length = addedLength;
      words = addedWords;
      following = take();
    }
    let settled = false;
    while (!settled) {
      const first = current[0] as Unit;
      if (current.length === 1) {
        if (!fits(first.text, limits)) {
          const head = firstPiece(first.text, limits);
          const rest = first.text.slice(head.length).trimStart();
          if (rest.length > 0) {
            giveBack([{ text: rest, opensParagraph: false }]);
          }
          current[0] = { text: head.trimEnd(), opensParagraph: first.opensParagraph };
        }
        settled = true;
      } else {
        const used = limits.tokens(joined(current));
        settled = used <= limits.available;
        if (!settled) {
          giveBack(current.splice(Math.max(1, Math.min(current.length - 1, shrunk(current.length, used, limits)))));
        }
      }
    }
    passages.push({ headingPath, text: joined(current) });
    await yieldToEventLoop();
    unit = take();
  }
  return passages;
}

export async function splitSections(sections: AsyncIterable<Section> | Iterable<Section>, budget: PassageBudget, limit = Number.POSITIVE_INFINITY): Promise<Passage[]> {
  const base = budget.measure("");
  const ownTokens = (text: string) => budget.measure(text) - base;
  const passages: Passage[] = [];
  for await (const section of sections) {
    if (passages.length > limit) {
      break;
    }
    passages.push(...(await sectionPassages(section, budget, ownTokens, budget.maxTokens - base, limit - passages.length)));
  }
  return passages;
}
