import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import arrowIcon from "./icons/arrowRight.svg";

export type UsageSubject =
  | { kind: "organization" }
  | { kind: "settings" }
  | { kind: "group"; usageGroupID: string };

interface Placement {
  top: number;
  right: number;
}

function subjectLabel(subject: UsageSubject): string {
  switch (subject.kind) {
    case "organization":
      return "Organization";
    case "settings":
      return "Usage group settings";
    case "group":
      return `Group: ${subject.usageGroupID}`;
  }
}

function SubjectOption({
  label,
  chosen,
  onChoose,
}: {
  label: string;
  chosen: boolean;
  onChoose: () => void;
}) {
  return (
    <button
      type="button"
      className="subject-option"
      aria-pressed={chosen}
      onClick={onChoose}
    >
      <span>{label}</span>
      {chosen && <span className="select-check" aria-hidden="true" />}
    </button>
  );
}

/*
 * The Usage screen's picker: a trigger in the style of the Console's select
 * that opens a popover with the Organization, the usage group settings and a
 * field for the exact ID of one usage group. The popover takes the focus
 * when it opens, Enter in the field opens that group, and Escape or an
 * outside click closes the popover.
 */
export function UsageSubjectPicker({
  subject,
  onChange,
}: {
  subject: UsageSubject;
  onChange: (subject: UsageSubject) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<Placement>();
  const [text, setText] = useState("");
  const open = placement !== undefined;

  function close(): void {
    setPlacement(undefined);
    trigger.current?.focus();
  }

  function choose(next: UsageSubject): void {
    onChange(next);
    close();
  }

  function openPopover(): void {
    if (!trigger.current) {
      return;
    }
    const box = trigger.current.getBoundingClientRect();
    if (subject.kind === "group") {
      setText(subject.usageGroupID);
    }
    setPlacement({ top: box.bottom + 4, right: window.innerWidth - box.right });
  }

  useLayoutEffect(() => {
    if (open) {
      popover.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    function outside(event: PointerEvent): void {
      const target = event.target as Node;
      if (
        popover.current?.contains(target) ||
        trigger.current?.contains(target)
      ) {
        return;
      }
      setPlacement(undefined);
    }
    function moved(): void {
      setPlacement(undefined);
    }
    document.addEventListener("pointerdown", outside);
    window.addEventListener("resize", moved);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("resize", moved);
    };
  }, [open]);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="select-trigger subject-trigger"
        aria-label="Show"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (open) {
            close();
            return;
          }
          openPopover();
        }}
      >
        <span>{subjectLabel(subject)}</span>
        <span className="select-chevron" aria-hidden="true" />
      </button>
      {placement &&
        createPortal(
          <div
            ref={popover}
            className="select-list subject-picker"
            role="dialog"
            aria-label="Show"
            tabIndex={-1}
            style={{ top: placement.top, right: placement.right }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                close();
              }
            }}
          >
            <SubjectOption
              label="Organization"
              chosen={subject.kind === "organization"}
              onChoose={() => choose({ kind: "organization" })}
            />
            <SubjectOption
              label="Usage group settings"
              chosen={subject.kind === "settings"}
              onChoose={() => choose({ kind: "settings" })}
            />
            <form
              className="subject-group"
              onSubmit={(event) => {
                event.preventDefault();
                if (text !== "") {
                  choose({ kind: "group", usageGroupID: text });
                }
              }}
            >
              <label htmlFor="usage-group-id">One usage group</label>
              <div className="subject-field">
                <input
                  id="usage-group-id"
                  aria-label="Usage group ID"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Type its exact ID, then Enter"
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                />
                <button
                  type="submit"
                  className="subject-go"
                  aria-label="Open this usage group"
                  disabled={text === ""}
                >
                  <img src={arrowIcon} alt="" />
                </button>
              </div>
            </form>
          </div>,
          document.body,
        )}
    </>
  );
}
