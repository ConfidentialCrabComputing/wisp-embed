import { useEffect, useSyncExternalStore } from "react";
import { initialSnapshot } from "./conversationTypes.js";
import type { ConversationControls, ConversationSnapshot } from "./conversationTypes.js";
import { useController } from "./conversationContext.js";

export type UseConversationValue = ConversationSnapshot & ConversationControls;

export function useConversation(): UseConversationValue {
  const controller = useController();
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, () => initialSnapshot);
  useEffect(() => controller.loadCapabilities(), [controller]);
  return { ...snapshot, ...controller.controls };
}
