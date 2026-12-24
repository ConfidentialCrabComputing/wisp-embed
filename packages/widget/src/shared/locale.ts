import type { Presentation } from "@usewisp/embed-protocol/installation";

export type Locale = "en" | "fr";

export type Translations = Presentation["translations"];

export type TranslatedTexts = Pick<Presentation, "welcome" | "starterQuestions" | "teaser" | "placeholder" | "blockTitle">;

/** The language of the widget: the one the Member chose, or with "auto" the one of the browser. */
export function localeOf(chosen: Locale | "auto", language: string = navigator.language): Locale {
  if (chosen !== "auto") {
    return chosen;
  }
  if (language.toLowerCase().startsWith("fr")) {
    return "fr";
  }
  return "en";
}

/** The texts of one language. A text that its translation lacks shows as the main one. */
export function textsIn(locale: Locale, main: TranslatedTexts, translations: Translations | undefined): TranslatedTexts {
  const translated = translations?.[locale] ?? {};
  let { starterQuestions } = main;
  if (translated.starterQuestions?.length) {
    ({ starterQuestions } = translated);
  }
  return {
    welcome: translated.welcome || main.welcome,
    teaser: translated.teaser || main.teaser,
    placeholder: translated.placeholder || main.placeholder,
    blockTitle: translated.blockTitle || main.blockTitle,
    starterQuestions,
  };
}
