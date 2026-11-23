import { createContext, useContext } from "react";
import type { ConversationController } from "./conversationController.js";

export const ConversationContext = createContext<ConversationController | null>(null);

export function useController(): ConversationController {
  const controller = useContext(ConversationContext);
  if (!controller) {
    throw new Error("Wisp Embed hooks must be used inside a ConversationProvider");
  }
  return controller;
}
