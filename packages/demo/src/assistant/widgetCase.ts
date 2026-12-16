import { createContext, useContext } from "react";
import type { ToolCard } from "@usewisp/embed-react/conversationStore";

/* How one Client Tool call looks in the chat. `detail` covers running, ok and declined; other failures show their own message. */
export interface CardView {
  title: string;
  detail: string;
  /* While the call waits for the user: the key its handler gave to askConfirmation, and the card to show. */
  confirmation?: { key: string; title: string; rows: [string, string][]; action: string };
}

/* Everything the chat widget takes from the product it is embedded in. */
export interface WidgetCase {
  product: string;
  title: string;
  welcomeTitle: string;
  welcomeText: string;
  placeholder: string;
  /* The language the End User speaks, when the product knows it; realtime dictation needs it, and without it dictation records a clip. */
  spokenLanguage?: string;
  /* A panel that is part of the page's layout instead of a launcher in the corner. */
  docked?: boolean;
  /* The dark theme, for a product whose page is dark. */
  dark?: boolean;
  /* Registers the Client Tool handlers; renders nothing. */
  Tools: () => null;
  /* A hook: what the user has open on the page, sent as a Contextual Update. */
  useShared: () => { text: string; label: string } | undefined;
  suggestions: (sharing: boolean) => string[];
  describe: (card: ToolCard) => CardView | undefined;
}

export const WidgetCaseContext = createContext<WidgetCase | undefined>(undefined);

export function useWidgetCase(): WidgetCase {
  const found = useContext(WidgetCaseContext);
  if (!found) {
    throw new Error("The chat widget needs a WidgetCase");
  }
  return found;
}
