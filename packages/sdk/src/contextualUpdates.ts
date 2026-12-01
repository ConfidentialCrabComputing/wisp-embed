import { contextualUpdatesSchema, maxContextualUpdatesPerRequest } from "@usewisp/embed-protocol/contextualUpdate";

export function checkedContextualUpdates(texts: string[] | undefined): string[] | undefined {
  if (texts === undefined || texts.length === 0) {
    return undefined;
  }
  if (!contextualUpdatesSchema.safeParse(texts).success) {
    throw new RangeError("Contextual Updates are at most 10 non-empty texts of at most 4 KB of UTF-8 each");
  }
  return [...texts];
}

export function keptContextualUpdates(texts: string[]): string[] {
  if (!Array.isArray(texts)) {
    throw new RangeError("Contextual Updates are a list of texts");
  }
  for (const text of texts) {
    checkedContextualUpdates([text]);
  }
  return texts.slice(-maxContextualUpdatesPerRequest);
}
