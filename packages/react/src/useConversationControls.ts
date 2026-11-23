import type { ConversationControls } from "./conversationTypes.js";
import { useController } from "./conversationContext.js";

export function useConversationControls(): ConversationControls {
  return useController().controls;
}
