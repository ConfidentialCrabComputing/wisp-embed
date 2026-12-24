import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { maxRowCharacters } from "../shared/messages.js";
import type { ToolCardRow, ToolEdits } from "../shared/messages.js";
import { isContact } from "./contactMemory.js";
import { Icon } from "./icons.js";
import type { PanelTexts } from "./panelTexts.js";
import type { Receipt } from "./receipts.js";
import type { PendingCard } from "./siteTools.js";

const maxContactCharacters = 200;

function LongField({ label, value, disabled, onChange }: { label: string; value: string; disabled: boolean; onChange: (value: string) => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const box = field.current;
    if (box && box.scrollHeight > 0) {
      box.style.height = "";
      box.style.height = `${box.scrollHeight + box.offsetHeight - box.clientHeight}px`;
    }
  }, [value]);
  return <textarea ref={field} rows={2} aria-label={label} value={value} maxLength={maxRowCharacters} disabled={disabled} onChange={(event) => onChange(event.target.value)} />;
}

function RowValue({ row, value, disabled, onChange, onKeyDown }: { row: ToolCardRow; value: string; disabled: boolean; onChange: (value: string) => void; onKeyDown: (event: KeyboardEvent) => void }) {
  if (!row.editable) {
    return row.value;
  }
  if (row.long) {
    return <LongField label={row.label} value={value} disabled={disabled} onChange={onChange} />;
  }
  return <input aria-label={row.label} value={value} maxLength={maxRowCharacters} disabled={disabled} onKeyDown={onKeyDown} onChange={(event) => onChange(event.target.value)} />;
}

/*
 * The frame of the panel is not allowed to submit forms, so the card is
 * confirmed by its button or by Enter in a field of one line. Only the rows
 * that the End User changed are sent as edits.
 */
export function RequestCardView({ pending, texts }: { pending: PendingCard; texts: PanelTexts }) {
  const { card, sending } = pending;
  const [remembered, setRemembered] = useState(pending.contact.read);
  const [contact, setContact] = useState(remembered);
  const [changed, setChanged] = useState<ToolEdits>({});
  const [missing, setMissing] = useState(false);
  const contactField = useRef<HTMLInputElement>(null);
  const cardBox = useRef<HTMLElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    const isWriting = active instanceof HTMLTextAreaElement && active.value !== "";
    if (isWriting || !window.matchMedia("(pointer: fine)").matches) {
      return;
    }
    const first = contactField.current ?? cardBox.current?.querySelector<HTMLElement>(".confirm");
    first?.focus({ preventScroll: true });
  }, []);
  const submit = () => {
    if (sending) {
      return;
    }
    if (card.contact?.required && !isContact(contact.trim())) {
      setMissing(true);
      contactField.current?.focus();
      return;
    }
    const edits = card.rows.flatMap(({ name, value }): [string, string][] => {
      const edit = changed[name ?? ""];
      if (name === undefined || edit === undefined || edit === value) {
        return [];
      }
      return [[name, edit]];
    });
    let given = "";
    if (card.contact) {
      given = contact.trim();
    }
    pending.confirm(given, Object.fromEntries(edits));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };
  const forget = () => {
    pending.contact.write("");
    setRemembered("");
    setContact("");
    contactField.current?.focus();
  };
  useEffect(() => {
    if (missing || Object.keys(changed).length > 0) {
      cardBox.current?.querySelector(".answers")?.scrollIntoView({ block: "nearest" });
    }
  }, [changed, missing]);
  return (
    <section ref={cardBox} className="request" aria-label={card.title}>
      <h3>{card.title}</h3>
      <dl>
        {card.rows.map((row, index) => (
          <div key={index} data-long={row.long || undefined}>
            <dt>{row.label}</dt>
            <dd>
              <RowValue row={row} value={changed[row.name ?? ""] ?? row.value} disabled={sending} onKeyDown={onKeyDown} onChange={(value) => setChanged((edits) => ({ ...edits, [row.name ?? ""]: value }))} />
            </dd>
          </div>
        ))}
      </dl>
      {card.contact && (
        <div className="contact">
          <label>
            {card.contact.label}
            <input ref={contactField} name="contact" value={contact} autoComplete="email" inputMode="email" maxLength={maxContactCharacters} disabled={sending} aria-invalid={missing || undefined} onKeyDown={onKeyDown} onChange={(event) => {
                setContact(event.target.value);
                setMissing(false);
              }}
            />
            {missing && <small role="alert">{texts.contactNeeded}</small>}
            {!missing && <small>{texts.contactPrivate}</small>}
          </label>
          {remembered !== "" && contact === remembered && (
            <small>
              {texts.contactKept}{" "}
              <button type="button" className="forget" disabled={sending} onClick={forget}>
                {texts.contactForget}
              </button>
            </small>
          )}
        </div>
      )}
      <div className="answers">
        <button type="button" className="confirm" disabled={sending} aria-busy={sending || undefined} onClick={submit}>
          <span>{card.confirm}</span>
          {sending && <span>{texts.sending}</span>}
        </button>
        <button type="button" className="decline" disabled={sending} onClick={pending.decline}>
          {texts.decline}
        </button>
      </div>
    </section>
  );
}

export function ReceiptView({ receipt, texts }: { receipt: Receipt; texts: PanelTexts }) {
  let { rows } = receipt;
  if (receipt.contact !== "") {
    rows = [...rows, { label: texts.contact, value: receipt.contact }];
  }
  return (
    <section className="receipt" aria-label={receipt.title}>
      <p className="sent">
        <Icon name="check" size={16} /> {texts.sent}
      </p>
      <h3>{receipt.title}</h3>
      <dl>
        {rows.map((row, index) => (
          <div key={index}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
