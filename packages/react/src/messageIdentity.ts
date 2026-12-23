import type { Message } from "./conversationStore.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function definedKeys(value: Record<string, unknown>): string[] {
  return Object.keys(value).filter((key) => value[key] !== undefined);
}

function sameValue(first: unknown, second: unknown): boolean {
  if (Object.is(first, second)) {
    return true;
  }
  if (Array.isArray(first) && Array.isArray(second)) {
    return first.length === second.length && first.every((item, index) => sameValue(item, second[index]));
  }
  if (!isRecord(first) || !isRecord(second)) {
    return false;
  }
  const keys = definedKeys(first);
  return keys.length === definedKeys(second).length && keys.every((key) => sameValue(first[key], second[key]));
}

/*
 * The next messages, with each one whose key and fields equal a previous
 * message replaced by that previous object, and the previous list itself
 * when nothing changed. A field set to undefined counts as absent, and the
 * order of fields does not count.
 */
export function keptIdentity(previous: readonly Message[], next: readonly Message[]): readonly Message[] {
  if (next === previous) {
    return previous;
  }
  const byKey = new Map(previous.map((message) => [message.key, message]));
  const kept = next.map((message) => {
    const earlier = byKey.get(message.key);
    if (earlier && sameValue(earlier, message)) {
      return earlier;
    }
    return message;
  });
  if (kept.length === previous.length && kept.every((message, index) => message === previous[index])) {
    return previous;
  }
  return kept;
}
