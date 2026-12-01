import { useEffect, type RefObject } from "react";

export function useOutsideDismiss(
  container: RefObject<HTMLElement | null>,
  open: boolean,
  onDismiss: () => void,
): void {
  useEffect(() => {
    if (!open) {
      return;
    }
    function dismissOutside(event: PointerEvent): void {
      if (!container.current?.contains(event.target as Node)) {
        onDismiss();
      }
    }
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, [container, open, onDismiss]);
}
