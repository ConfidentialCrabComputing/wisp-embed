import type { Locale } from "../shared/locale.js";

export interface LoaderTexts {
  open: string;
  close: string;
  panel: string;
  loading: string;
  failed: string;
  retry: string;
  tab: string;
  search: string;
  placeholder: string;
  teaser: string;
  hideTeaser: string;
  blockTitle: string;
  blockNote: string;
}

const english: LoaderTexts = {
  open: "Ask a question",
  close: "Close the assistant",
  panel: "Assistant",
  loading: "Opening the assistant…",
  failed: "The assistant did not open. The rest of the page works as usual.",
  retry: "Try again",
  tab: "A question?",
  search: "Search or ask",
  placeholder: "Ask a question…",
  teaser: "Need a hand? Ask me anything about this page.",
  hideTeaser: "Hide this message",
  blockTitle: "A question about this page?",
  blockNote: "The AI assistant answers right away",
};

const french: LoaderTexts = {
  open: "Poser une question",
  close: "Fermer l’assistant",
  panel: "Assistant",
  loading: "Ouverture de l’assistant…",
  failed: "L’assistant ne s’est pas ouvert. Le reste de la page fonctionne normalement.",
  retry: "Réessayer",
  tab: "Une question ?",
  search: "Chercher ou demander",
  placeholder: "Posez une question…",
  teaser: "Besoin d’aide ? Posez-moi une question sur cette page.",
  hideTeaser: "Masquer ce message",
  blockTitle: "Une question sur cette page ?",
  blockNote: "L’assistant IA répond tout de suite",
};

export function loaderTexts(locale: Locale): LoaderTexts {
  if (locale === "fr") {
    return french;
  }
  return english;
}
