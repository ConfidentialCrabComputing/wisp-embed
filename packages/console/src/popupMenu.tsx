import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

interface Placement {
  right: number;
  top?: number;
  bottom?: number;
  above: boolean;
}

const gap = 4;
const menuHeight = 200;

function placementOf(button: HTMLElement): Placement {
  const box = button.getBoundingClientRect();
  const right = window.innerWidth - box.right;
  const roomBelow = window.innerHeight - box.bottom;
  if (roomBelow < menuHeight + gap && box.top > menuHeight + gap) {
    return { right, bottom: window.innerHeight - box.top + gap, above: true };
  }
  return { right, top: box.bottom + gap, above: false };
}

/*
 * A "⋯" button whose menu renders in document.body at a fixed position under
 * the button (above it when the room below is short), so no table or
 * scrolling container clips it. Outside clicks, Escape, scrolling and
 * resizing close it.
 */
export function PopupMenu({
  label,
  children,
}: {
  label: string;
  children: (close: () => void) => ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<Placement>();

  const open = placement !== undefined;

  function close(): void {
    setPlacement(undefined);
  }

  useLayoutEffect(() => {
    if (!placement || !menu.current) {
      return;
    }
    menu.current
      .querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus();
  }, [open]);

  useEffect(() => {
    if (!placement) {
      return;
    }
    function outside(event: PointerEvent): void {
      const target = event.target as Node;
      if (menu.current?.contains(target) || button.current?.contains(target)) {
        return;
      }
      close();
    }
    function key(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        close();
        button.current?.focus();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [placement]);

  return (
    <>
      <button
        ref={button}
        type="button"
        className="popup-menu-button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (placement || !button.current) {
            close();
            return;
          }
          setPlacement(placementOf(button.current));
        }}
      >
        ⋯
      </button>
      {placement &&
        createPortal(
          <div
            ref={menu}
            className="popup-menu"
            role="menu"
            aria-label={label}
            data-above={placement.above || undefined}
            style={{
              right: placement.right,
              top: placement.top,
              bottom: placement.bottom,
            }}
          >
            {children(close)}
          </div>,
          document.body,
        )}
    </>
  );
}
