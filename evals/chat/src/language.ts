import type { Language } from "./types.js";

const stopwords: Record<Exclude<Language, "ru">, string[]> = {
  en: ["the", "and", "you", "your", "was", "is", "are", "be", "for", "of", "to", "it", "what", "which", "should", "have", "has", "done", "can", "with", "on", "by", "not", "yes", "no", "made", "one", "this", "that", "there", "had", "were"],
  fr: ["le", "la", "les", "et", "vous", "votre", "est", "sont", "pour", "de", "des", "un", "une", "a", "été", "que", "quel", "quelle", "avec", "pas", "oui", "non", "du"],
  de: ["der", "die", "das", "und", "sie", "ihr", "ist", "sind", "für", "von", "ein", "eine", "wurde", "nicht", "mit", "soll", "welche", "den", "zu", "ja", "nein", "es", "ich", "hast", "noch", "zusätzlich", "derzeit", "aktuell"],
};

export function detectLanguage(text: string): Language | "unknown" {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) {
    return "unknown";
  }
  const cyrillic = text.match(/\p{Script=Cyrillic}/gu) ?? [];
  if (cyrillic.length / letters.length > 0.15) {
    return "ru";
  }
  const words = text.toLowerCase().split(/[^\p{L}]+/u);
  let best: Language | "unknown" = "unknown";
  let bestScore = 0;
  for (const [language, list] of Object.entries(stopwords)) {
    const score = words.filter((word) => list.includes(word)).length;
    if (score > bestScore) {
      best = language as Language;
      bestScore = score;
    }
  }
  return best;
}
