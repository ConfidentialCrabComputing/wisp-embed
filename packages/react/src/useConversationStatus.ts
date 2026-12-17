import { useCallback, useRef, useSyncExternalStore } from "react";
import { sameStatus } from "./conversationStatus.js";
import type { StatusValue } from "./conversationStatus.js";
import { initialSnapshot } from "./conversationTypes.js";
import { useController } from "./conversationContext.js";

const serverStatus: StatusValue = { status: initialSnapshot.status };

export function useConversationStatus(): StatusValue {
  const controller = useController();
  const cached = useRef(serverStatus);
  const getStatus = useCallback(() => {
    const { status, message, retryAt, limitScope } = controller.getSnapshot();
    const next = { status, message, retryAt, limitScope };
    if (!sameStatus(cached.current, next)) {
      cached.current = next;
    }
    return cached.current;
  }, [controller]);
  return useSyncExternalStore(controller.subscribe, getStatus, () => serverStatus);
}
