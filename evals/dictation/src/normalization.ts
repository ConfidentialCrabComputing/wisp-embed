export const normalizationVersion = 1;

export const languages = ["en", "ru", "de", "fr", "es", "ja"] as const;
export type Language = (typeof languages)[number];
export type ClipLanguage = Language | "none";

const characterLanguages: readonly ClipLanguage[] = ["ja"];

export function usesCharacters(language: ClipLanguage): boolean {
  return characterLanguages.includes(language);
}

export function normalize(text: string, language: ClipLanguage): string {
  let locale = "en";
  if (language !== "none") {
    locale = language;
  }
  const folded = text
    .normalize("NFKC")
    .toLocaleLowerCase(locale)
    .replace(/[\p{Sc}%]/gu, " $& ")
    .replace(/[^\p{L}\p{N}\p{Sc}%]+/gu, " ")
    .trim();
  if (usesCharacters(language)) {
    return folded.replace(/\s+/g, "");
  }
  return folded.replace(/\s+/g, " ");
}

export function units(normalized: string, language: ClipLanguage): string[] {
  if (normalized === "") {
    return [];
  }
  if (usesCharacters(language)) {
    return [...normalized];
  }
  return normalized.split(" ");
}

export function referenceVariants(reference: string): string[] {
  const group = /\{([^{}]*)\}/.exec(reference);
  if (!group) {
    return [reference];
  }
  const before = reference.slice(0, group.index);
  const after = reference.slice(group.index + group[0].length);
  return (group[1] ?? "").split("|").flatMap((option) => referenceVariants(`${before}${option}${after}`));
}
