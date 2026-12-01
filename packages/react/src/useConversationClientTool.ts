import { useEffect, useMemo } from "react";
import type { ToolHandler } from "@usewisp/embed-sdk/toolRound";
import { useController } from "./conversationContext.js";

export function useConversationClientTool(name: string, handler: ToolHandler): void {
  const controller = useController();
  const holder = useMemo<{ current: ToolHandler }>(() => ({ current: handler }), [name]);
  holder.current = handler;
  useEffect(() => controller.tools.register(name, holder), [controller, name, holder]);
}
