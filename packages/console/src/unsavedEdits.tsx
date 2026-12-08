import { createContext, useContext, useEffect, useRef } from "react";
import type { ReactNode, RefObject } from "react";

const UnsavedEditsContext = createContext<RefObject<boolean>>({
  current: false,
});

/*
 * Shares whether the Assistant editor holds unsaved changes, so that a
 * Copilot proposal never saves under a draft that a later save of the editor
 * would write over.
 */
export function UnsavedEditsProvider({ children }: { children: ReactNode }) {
  const unsaved = useRef(false);
  return <UnsavedEditsContext value={unsaved}>{children}</UnsavedEditsContext>;
}

export function useReportUnsavedEdits(unsaved: boolean): void {
  const shared = useContext(UnsavedEditsContext);
  useEffect(() => {
    shared.current = unsaved;
    return () => {
      shared.current = false;
    };
  }, [shared, unsaved]);
}

export function useHasUnsavedEdits(): () => boolean {
  const shared = useContext(UnsavedEditsContext);
  return () => shared.current;
}
