import { contextualUpdatesSchema } from "@wisp-embed/protocol/contextualUpdate";

export function checkedContextualUpdates(texts: string[] | undefined): string[] | undefined {
  if (texts === undefined || texts.length === 0) {
    return undefined;
  }
  if (!contextualUpdatesSchema.safeParse(texts).success) {
    throw new RangeError("Contextual Updates are at most 10 non-empty texts of at most 4 KB of UTF-8 each");
  }
  return [...texts];
}
