import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";

export interface SelectOption {
  value: string;
  label: string;
  detail?: string;
}

interface Placement {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
}

const gap = 4;
const edge = 8;
const rowHeight = 36;
const minimumHeight = rowHeight + 8;

function placementOf(trigger: HTMLElement, count: number): Placement {
  const box = trigger.getBoundingClientRect();
  const height = count * rowHeight + 12;
  const roomBelow = window.innerHeight - box.bottom - gap - edge;
  const roomAbove = box.top - gap - edge;
  if (roomBelow < height && roomAbove > roomBelow) {
    return {
      left: box.left,
      width: box.width,
      maxHeight: Math.max(minimumHeight, roomAbove),
      bottom: window.innerHeight - box.top + gap,
    };
  }
  return {
    left: box.left,
    width: box.width,
    maxHeight: Math.max(minimumHeight, roomBelow),
    top: box.bottom + gap,
  };
}

function reveal(
  list: HTMLElement | null,
  option: Element | null | undefined,
): void {
  if (!list || !(option instanceof HTMLElement)) {
    return;
  }
  if (option === list.firstElementChild) {
    list.scrollTop = 0;
    return;
  }
  const top = option.offsetTop;
  const bottom = top + option.offsetHeight;
  if (top < list.scrollTop) {
    list.scrollTop = top;
    return;
  }
  if (bottom > list.scrollTop + list.clientHeight) {
    list.scrollTop = bottom - list.clientHeight;
  }
}

/*
 * A select in the Console's style: a trigger button and a listbox that
 * renders in document.body at a fixed position, so no table clips it. Arrow
 * keys move the highlight, Enter or Space chooses, Escape and outside clicks
 * close, and the focus returns to the trigger.
 */
export function Select({
  label,
  value,
  options,
  disabled = false,
  inline = false,
  onChange,
}: {
  label: string;
  value: string;
  options: SelectOption[];
  disabled?: boolean;
  inline?: boolean;
  onChange: (value: string) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ x: number; y: number }>(undefined);
  const [placement, setPlacement] = useState<Placement>();
  const [active, setActive] = useState(0);
  const open = placement !== undefined;
  const selected = options.find((option) => option.value === value);

  function close(): void {
    setPlacement(undefined);
    trigger.current?.focus();
  }

  function openList(): void {
    if (!trigger.current || disabled) {
      return;
    }
    setActive(
      Math.max(
        0,
        options.findIndex((option) => option.value === value),
      ),
    );
    pointer.current = undefined;
    setPlacement(placementOf(trigger.current, options.length));
  }

  function choose(index: number): void {
    const option = options[index];
    if (option && option.value !== value) {
      onChange(option.value);
    }
    close();
  }

  function pointerMoved(event: ReactPointerEvent, index: number): void {
    const last = pointer.current;
    pointer.current = { x: event.clientX, y: event.clientY };
    if (last === undefined && event.movementX === 0 && event.movementY === 0) {
      return;
    }
    if (last?.x === event.clientX && last.y === event.clientY) {
      return;
    }
    setActive(index);
  }

  function highlight(index: number): void {
    setActive(index);
    reveal(list.current, list.current?.children[index]);
  }

  useLayoutEffect(() => {
    if (open) {
      list.current?.focus();
      reveal(list.current, list.current?.querySelector("[data-active]"));
    }
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    function outside(event: PointerEvent): void {
      const target = event.target as Node;
      if (list.current?.contains(target) || trigger.current?.contains(target)) {
        return;
      }
      setPlacement(undefined);
    }
    function scrolled(event: Event): void {
      if (list.current?.contains(event.target as Node)) {
        return;
      }
      setPlacement(undefined);
    }
    function resized(): void {
      setPlacement(undefined);
    }
    document.addEventListener("pointerdown", outside);
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", resized);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", resized);
    };
  }, [open]);

  function onListKey(event: KeyboardEvent): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      highlight(Math.min(options.length - 1, active + 1));
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      highlight(Math.max(0, active - 1));
    }
    if (event.key === "Home") {
      event.preventDefault();
      highlight(0);
    }
    if (event.key === "End") {
      event.preventDefault();
      highlight(options.length - 1);
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(active);
    }
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      close();
    }
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="select-trigger"
        data-inline={inline || undefined}
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (open) {
            close();
            return;
          }
          openList();
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            openList();
          }
        }}
      >
        <span>{selected?.label ?? ""}</span>
        <span className="select-chevron" aria-hidden="true" />
      </button>
      {placement &&
        createPortal(
          <div
            ref={list}
            className="select-list"
            role="listbox"
            aria-label={label}
            tabIndex={-1}
            data-above={placement.bottom !== undefined || undefined}
            style={{
              left: placement.left,
              minWidth: placement.width,
              maxHeight: placement.maxHeight,
              top: placement.top,
              bottom: placement.bottom,
            }}
            onKeyDown={onListKey}
          >
            {options.map((option, index) => (
              <div
                key={option.value}
                role="option"
                aria-selected={option.value === value}
                data-active={index === active || undefined}
                onPointerMove={(event) => pointerMoved(event, index)}
                onClick={() => choose(index)}
              >
                <span>
                  {option.label}
                  {option.detail && <small>{option.detail}</small>}
                </span>
                {option.value === value && (
                  <span className="select-check" aria-hidden="true" />
                )}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
