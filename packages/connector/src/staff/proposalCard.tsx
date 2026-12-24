import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { RichText } from "@wisp-embed/widget/richText";
import type { RefObject } from "react";
import type { FieldValue, Proposal, ProposalField } from "../contract.js";
import { ConnectorRefusal } from "./connectorAPI.js";
import type { ConnectorAPI } from "./connectorAPI.js";
import type { StaffTexts } from "./staffTexts.js";
import { dayOf, timeOf } from "./typedDates.js";

export interface CardProps {
  api: ConnectorAPI;
  texts: StaffTexts;
  proposal: Proposal;
  onDecided: (proposal: Proposal) => Promise<void> | void;
  /** Another proposal took the place of this one, such as a refreshed one or a refusal to send. */
  onReplaced?: (proposal: Proposal) => void;
  /** Changes when something was decided elsewhere, so that a waiting card looks if it still holds. */
  revision?: number;
  /** Tells what pressing the first button would do, for a button that does it on several cards; nothing once the card is decided. */
  onWaiting?: (waiting: WaitingCard | undefined) => void;
}

export interface WaitingCard {
  tool: string;
  label: string;
  approve: () => Promise<void>;
}

const amounts = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2, trailingZeroDisplay: "stripIfInteger" });

function spoken(field: ProposalField, value: FieldValue, texts: StaffTexts): string {
  if (field.kind === "date") {
    return new Date(`${value}T12:00:00`).toLocaleDateString(texts.locale, { weekday: "short", day: "numeric", month: "long", year: "numeric" });
  }
  if (field.unit === "€") {
    return `€${amounts.format(Number(value))}`;
  }
  return [String(value), field.unit].filter(Boolean).join(" ");
}

function label(field: ProposalField, value: FieldValue | null, texts: StaffTexts): string {
  if (value === null || value === "") {
    return "—";
  }
  return field.options?.find((entry) => entry.value === value)?.label ?? spoken(field, value, texts);
}

function Editor({ field, value, texts, onChange }: { field: ProposalField; value: FieldValue; texts: StaffTexts; onChange: (value: FieldValue) => void }) {
  const shared = { "aria-label": field.label, value };
  if (field.kind === "longText") {
    return <textarea {...shared} rows={3} onChange={(event) => onChange(event.target.value)} />;
  }
  if (field.kind === "choice") {
    return (
      <span className="choices" role="radiogroup" aria-label={field.label}>
        {field.options?.map((option) => (
          <button key={option.value} type="button" role="radio" aria-checked={option.value === value} onClick={() => onChange(option.value)}>
            {option.label}
          </button>
        ))}
      </span>
    );
  }
  if (field.kind === "number") {
    const step = (change: number) => onChange(Math.min(field.maximum ?? Infinity, Math.max(field.minimum ?? 0, (Number(value) || 0) + change)));
    return (
      <span className="stepper">
        <button type="button" aria-label={`${field.label} −1`} onClick={() => step(-1)}>
          −
        </button>
        <input {...shared} inputMode="numeric" size={Math.max(2, String(value).length)} onFocus={(event) => event.target.select()} onChange={(event) => onChange(event.target.value)} />
        <button type="button" aria-label={`${field.label} +1`} onClick={() => step(1)}>
          +
        </button>
        {field.unit}
      </span>
    );
  }
  if (field.kind === "price") {
    return (
      <span className="amount">
        {field.unit}
        <input {...shared} inputMode="decimal" size={8} onFocus={(event) => event.target.select()} onChange={(event) => onChange(event.target.value)} />
      </span>
    );
  }
  let placeholder: string | undefined;
  let read = (typed: string) => typed;
  if (field.kind === "date") {
    placeholder = texts.datePlaceholder;
    read = (typed) => dayOf(typed, new Date().toLocaleDateString("sv-SE"));
  }
  if (field.name === "start") {
    read = timeOf;
  }
  return <input {...shared} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} onBlur={(event) => onChange(read(event.target.value))} />;
}

/** What the card shows first: each value as proposed, and nothing for a line that starts left out. */
function startOf(fields: ProposalField[]): Record<string, FieldValue> {
  return Object.fromEntries(
    fields.map((field) => {
      if (field.tick === "out") {
        return [field.name, ""];
      }
      return [field.name, field.value];
    }),
  );
}

function Line({ field, value, open, texts, onChange }: { field: ProposalField; value: FieldValue; open: boolean; texts: StaffTexts; onChange: (value: FieldValue) => void }) {
  const isIn = value !== "";
  const turn = () => {
    if (isIn) {
      onChange("");
    } else {
      onChange(field.value);
    }
  };
  return (
    <div className="field line" data-out={!isIn || undefined}>
      <dt>
        <button type="button" role="checkbox" aria-checked={isIn} disabled={!open} onClick={turn}>
          {field.label}
        </button>
      </dt>
      <dd>
        {!isIn && <span>{label(field, field.before, texts)}</span>}
        {!isIn && open && <span>→ {label(field, field.value, texts)}</span>}
        {isIn && field.before !== null && <del title={texts.now}>{label(field, field.before, texts)}</del>}
        {isIn && <ins title={texts.next}>{label(field, value, texts)}</ins>}
      </dd>
    </div>
  );
}

function Field({ field, value, open, texts, onChange }: { field: ProposalField; value: FieldValue; open: boolean; texts: StaffTexts; onChange: (value: FieldValue) => void }) {
  const [shown, setShown] = useState(false);
  const isDay = open && field.kind === "date" && /^\d{4}-\d{2}-\d{2}$/.test(String(value));
  let look = texts.showArticle;
  if (shown) {
    look = texts.editArticle;
  }
  return (
    <div className="field" data-long={field.kind === "longText" || undefined}>
      <dt>{field.label}</dt>
      <dd>
        {field.before !== null && field.before !== value && field.kind !== "longText" && <del title={texts.now}>{label(field, field.before, texts)}</del>}
        {open && field.editable && !shown && <Editor field={field} value={value} texts={texts} onChange={onChange} />}
        {isDay && field.editable && <small>{spoken(field, value, texts)}</small>}
        {!(open && field.editable) && <ins title={texts.next}>{label(field, value, texts)}</ins>}
        {shown && (
          <div className="article">
            <RichText text={String(value)} site={location.origin} />
          </div>
        )}
        {field.article && open && (
          <button type="button" className="plain" onClick={() => setShown(!shown)}>
            {look}
          </button>
        )}
      </dd>
    </div>
  );
}

/** What a person reads on a card, to know if another one says the same. */
const shownBy = ({ title, note, about, fields, outcomes, usual, total }: Proposal) => JSON.stringify([title, note, about, fields, outcomes, usual, total]);

const times = /\b(?:[01]\d|2[0-3]):[0-5]\d\b/g;

/** The free times that a refusal names, when the card has a time to choose. */
function timesIn(problem: string, proposal: Proposal, chosen: FieldValue | undefined): string[] {
  if (!proposal.fields.some((field) => field.name === "start")) {
    return [];
  }
  return [...new Set(problem.match(times))].filter((time) => time !== chosen);
}

/*
 * Keeps what is below a card where it was when the card gets shorter, since
 * the next button is there: the list scrolls by as much, and when it cannot,
 * the card keeps its height.
 */
function useSteadyHeight(card: RefObject<HTMLElement | null>, state: string): (() => void) {
  const bottom = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const box = card.current;
    const scroll = box?.closest(".scroll");
    if (!box || !scroll || bottom.current === undefined) {
      return;
    }
    scroll.scrollTop += box.getBoundingClientRect().bottom - bottom.current;
    const missing = bottom.current - box.getBoundingClientRect().bottom;
    if (missing > 1) {
      box.style.minHeight = `${box.offsetHeight + missing}px`;
    }
    bottom.current = undefined;
  }, [state]);
  return () => {
    bottom.current = card.current?.getBoundingClientRect().bottom;
  };
}

/*
 * A change that waits for a person. Everything it shows comes from the back
 * office, never from the text of the model. Approving sends the edited
 * values once; when the answer is lost, the card reads the proposal again
 * instead of sending it again.
 */
export function ProposalCard({ api, texts, proposal: first, onDecided, onReplaced, revision = 0, onWaiting }: CardProps) {
  const [proposal, setProposal] = useState(first);
  const [values, setValues] = useState(() => startOf(first.fields));
  const [busy, setBusy] = useState("");
  const running = useRef(false);
  const [lost, setLost] = useState(false);
  const [undone, setUndone] = useState(false);
  const [problem, setProblem] = useState("");
  const [notTold, setNotTold] = useState(false);
  const [updated, setUpdated] = useState(false);
  const card = useRef<HTMLElement>(null);
  const hold = useSteadyHeight(card, `${proposal.state} ${undone}`);
  useEffect(() => setProposal(first), [first]);

  const settle = async (decided: Proposal) => {
    hold();
    setLost(false);
    setProposal(decided);
    if (decided.state !== "waiting") {
      try {
        await onDecided(decided);
      } catch {
        setNotTold(true);
      }
    }
  };
  const once = async (key: string, work: () => Promise<void>, onLost: () => Promise<void> | void) => {
    if (running.current) {
      return;
    }
    running.current = true;
    setBusy(key);
    setProblem("");
    try {
      await work();
    } catch (error) {
      if (error instanceof ConnectorRefusal) {
        setProblem(texts.refusals[error.message] ?? error.message);
      } else {
        await onLost();
      }
    } finally {
      running.current = false;
      setBusy("");
    }
  };
  /** The card as it is now. When something it depends on changed, a new one takes its place, with what the person had typed. */
  const refresh = async (): Promise<Proposal> => {
    const now = await api.proposal(proposal.proposalID);
    if (!now.outdated) {
      if (now.state !== proposal.state) {
        setProposal(now);
      }
      return now;
    }
    const next = await api.again(proposal.proposalID);
    const [before, after] = [startOf(proposal.fields), startOf(next.fields)];
    setValues((typed) => ({ ...after, ...Object.fromEntries(Object.entries(typed).filter(([name, value]) => name in after && value !== before[name])) }));
    setProposal(next);
    setUpdated(true);
    onReplaced?.(next);
    return next;
  };
  const readAgain = () => api.proposal(proposal.proposalID).then(settle, () => setLost(true));
  const decide = (key: string, work: () => Promise<Proposal>) => once(key, async () => settle(await work()), readAgain);
  const replace = (key: string, work: () => Promise<Proposal>) =>
    void once(
      key,
      async () => {
        const next = await work();
        setValues(startOf(next.fields));
        setProposal(next);
        onReplaced?.(next);
      },
      () => setProblem(texts.noAnswer),
    );
  const undo = () =>
    void once(
      "undo",
      async () => {
        await api.undo(proposal.entryID ?? "");
        setUndone(true);
        await onDecided({ ...proposal, state: "refused", summary: `Undone: ${proposal.summary ?? proposal.title}` });
      },
      () => setProblem(texts.noAnswer),
    );
  const open = proposal.state === "waiting" && !lost;
  const sent = Object.fromEntries(proposal.fields.map((field) => [field.name, field.value]));
  const { total, usual } = proposal;
  const counted = Number(values[total?.field ?? ""]) || 0;
  const isUnusual = usual !== undefined && Number(values[usual.field]) > usual.most;
  let outcomes = proposal.outcomes;
  if (outcomes.length === 0) {
    outcomes = [{ key: "approve", label: texts.approve }];
  }
  const latest = useRef(values);
  latest.current = values;
  /* What the card shows is what gets approved: when it comes out differently now, the person sees it and presses again. */
  const approve = (key: string) =>
    decide(key, async () => {
      const now = await refresh();
      if (now.state !== "waiting" || shownBy(now) !== shownBy(proposal)) {
        return now;
      }
      return api.apply(now.proposalID, { ...latest.current, outcome: key });
    });
  const [main] = outcomes;
  const approveMain = useRef(() => approve(main?.key ?? "approve"));
  approveMain.current = () => approve(main?.key ?? "approve");
  useEffect(() => {
    if (!open || isUnusual) {
      onWaiting?.(undefined);
      return;
    }
    onWaiting?.({ tool: proposal.tool, label: main?.label ?? texts.approve, approve: () => approveMain.current() });
  }, [open, isUnusual, proposal.proposalID]);
  useEffect(() => {
    if (revision > 0 && open && !running.current) {
      void refresh().catch((error: unknown) => {
        if (error instanceof ConnectorRefusal) {
          setProblem(error.message);
        }
      });
    }
  }, [revision]);
  let outcome = "";
  if (lost) {
    outcome = texts.states.uncertain;
  } else if (undone) {
    outcome = texts.undone;
  } else if (proposal.state !== "waiting") {
    outcome = texts.states[proposal.state];
  }
  return (
    <section ref={card} className="card" data-state={proposal.state} aria-label={proposal.title} tabIndex={-1}>
      <h3>{proposal.title}</h3>
      {proposal.note && <p className="note">{proposal.note}</p>}
      {open && updated && (
        <p className="note" role="status">
          {texts.updated}
        </p>
      )}
      {(proposal.about.length > 0 || proposal.fields.length > 0) && (
        <dl inert={busy !== ""}>
          {proposal.about.map((entry) => (
            <div key={entry.label} className="field about">
              <dt>{entry.label}</dt>
              <dd>
                <span>{entry.value}</span>
              </dd>
            </div>
          ))}
          {proposal.fields.map((field) => {
            let value = sent[field.name] ?? field.value;
            if (open) {
              value = values[field.name] ?? field.value;
            }
            const shared = { field, value, open, texts, onChange: (next: FieldValue) => setValues((current) => ({ ...current, [field.name]: next })) };
            if (field.tick) {
              return <Line key={field.name} {...shared} />;
            }
            return <Field key={field.name} {...shared} />;
          })}
          {total && open && (
            <div className="field total">
              <dt>{total.label}</dt>
              <dd>
                <ins>€{amounts.format(counted * total.unitPrice)}</ins>
              </dd>
            </div>
          )}
        </dl>
      )}
      {open && isUnusual && (
        <p className="problem" role="status">
          {usual.text}
        </p>
      )}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      {problem && open && timesIn(problem, proposal, values.start).length > 0 && (
        <span className="choices" role="group" aria-label={texts.freeAt}>
          {timesIn(problem, proposal, values.start).map((time) => (
            <button
              key={time}
              type="button"
              onClick={() => {
                setValues((current) => ({ ...current, start: time }));
                setProblem("");
              }}
            >
              {time}
            </button>
          ))}
        </span>
      )}
      {open && (
        <div className="decide">
          {outcomes.map((entry, index) => {
            let name = "approve";
            if (index > 0) {
              name = "second";
            }
            let text = entry.label;
            if (isUnusual && index === 0) {
              text = texts.anyway.replace("{value}", String(values[usual.field]));
            }
            return (
              <button key={entry.key} type="button" className={name} disabled={busy !== ""} aria-busy={busy === entry.key || undefined} onClick={() => void approve(entry.key)}>
                {text}
              </button>
            );
          })}
          {proposal.others.map((entry) => (
            <button key={entry.label} type="button" className="second" disabled={busy !== ""} onClick={() => replace(entry.label, () => api.propose(entry.tool, entry.arguments))}>
              {entry.label}
            </button>
          ))}
          <button type="button" className="plain" disabled={busy !== ""} onClick={() => void decide("refuse", () => api.refuse(proposal.proposalID))}>
            {texts.refuse}
          </button>
        </div>
      )}
      {outcome && (
        <div className="decide decided">
          <p className="outcome" role="status">
            {outcome} {proposal.state === "applied" && !undone && proposal.summary}
          </p>
          {proposal.state === "applied" && proposal.undoable && !undone && (
            <button type="button" className="plain" disabled={busy !== ""} onClick={undo}>
              {texts.undo}
            </button>
          )}
          {(proposal.state === "stale" || proposal.state === "replaced") && (
            <button type="button" className="second" disabled={busy !== ""} onClick={() => replace("again", () => api.again(proposal.proposalID))}>
              {texts.again}
            </button>
          )}
          {lost && (
            <button type="button" className="plain" onClick={() => decide("check", () => api.proposal(proposal.proposalID))}>
              {texts.check}
            </button>
          )}
        </div>
      )}
      {notTold && <p className="note">{texts.notTold}</p>}
    </section>
  );
}
