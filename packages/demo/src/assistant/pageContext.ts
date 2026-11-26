import { useEffect } from "react";
import { useWidgetCase } from "./widgetCase.js";

/* Sends what the user has open on the page as a Contextual Update, again for each new Conversation. Returns its label for the chip. */
export function useSharedContext(conversationID: string | undefined, sendContextualUpdate: (text: string) => Promise<void>): string | undefined {
  const shared = useWidgetCase().useShared();
  const text = shared?.text;
  useEffect(() => {
    if (!conversationID || !text) {
      return;
    }
    sendContextualUpdate(text).catch((error: unknown) => console.warn("The Contextual Update was not sent", error));
  }, [conversationID, text, sendContextualUpdate]);
  return shared?.label;
}
