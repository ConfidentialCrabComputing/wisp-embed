import { useRef, useState } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { Attention, LogEntry } from "../contract.js";
import { pictureAddress } from "./view.js";
import type { BoardView, CalendarView, OfficeView, TableView, ViewAction } from "./view.js";

type Run = (action: ViewAction) => void;

const shownActions = 2;

/** An action that this person has no right to stays visible, and says who can do it. */
function ActionButton({ action, run }: { action: ViewAction; run: Run }) {
  if (action.cannot) {
    return (
      <button type="button" aria-disabled="true" className="cannot" title={action.cannot}>
        {action.label}
        <small>{action.cannot}</small>
      </button>
    );
  }
  return (
    <button type="button" onClick={() => run(action)}>
      {action.label}
    </button>
  );
}

/** A button that opens a menu of actions. Escape or a click elsewhere closes it. */
function Menu({ actions, run, children, ...opening }: { actions: ViewAction[]; run: Run; children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const opener = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const open = () => {
    const place = opener.current?.getBoundingClientRect();
    if (!menu.current || !place) {
      return;
    }
    menu.current.showPopover();
    const { offsetHeight, offsetWidth } = menu.current;
    menu.current.style.left = `${Math.max(8, place.right - offsetWidth)}px`;
    menu.current.style.top = `${Math.min(place.bottom + 6, window.innerHeight - offsetHeight - 8)}px`;
    menu.current.querySelector("button")?.focus();
  };
  return (
    <>
      <button {...opening} ref={opener} type="button" aria-haspopup="true" onClick={open}>
        {children}
      </button>
      <div ref={menu} popover="auto" className="more">
        {actions.map((action) => (
          <ActionButton
            key={action.label}
            action={action}
            run={(chosen) => {
              menu.current?.hidePopover();
              run(chosen);
            }}
          />
        ))}
      </div>
    </>
  );
}

function Actions({ actions, run }: { actions: ViewAction[]; run: Run }) {
  let shown = actions;
  if (actions.length > shownActions) {
    shown = actions.slice(0, 1);
  }
  return (
    <div className="actions">
      {shown.map((action) => (
        <ActionButton key={action.label} action={action} run={run} />
      ))}
      {shown.length < actions.length && (
        <Menu actions={actions.slice(shown.length)} run={run}>
          More
        </Menu>
      )}
    </div>
  );
}

const picture = (name: string) => <img src={pictureAddress(name)} alt="" loading="lazy" />;

function Table({ view, run, group: asked, onGroup }: { view: TableView; run: Run; group: string; onGroup: (key: string) => void }) {
  const chosen = view.groups?.find((entry) => entry.key === asked)?.key ?? view.groups?.[0]?.key;
  const group = view.groups?.find((entry) => entry.key === chosen);
  const rows = group?.rows ?? view.rows;
  const actions = group?.actions ?? view.actions ?? [];
  const choice = view.groups && (
    <div className="days" role="group" aria-label={view.label}>
      {view.groups.map((group) => (
        <button key={group.key} type="button" aria-pressed={group.key === chosen} onClick={() => onGroup(group.key)}>
          {group.label}
        </button>
      ))}
    </div>
  );
  const top = (choice || actions.length > 0) && (
    <div className="calendar-top">
      {choice}
      <Actions actions={actions} run={run} />
    </div>
  );
  if (rows.length === 0) {
    return (
      <>
        {top}
        <p className="empty">{view.empty}</p>
      </>
    );
  }
  return (
    <>
    {top}
    <div className="table">
      <table>
        <thead>
          <tr>
            {view.columns.map((column) => (
              <th key={column}>{column}</th>
            ))}
            <th aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.recordID}>
              {row.cells.map((cell, index) => (
                <td key={view.columns[index]} data-label={view.columns[index]} data-tone={cell.tone}>
                  <div>
                    {cell.picture && picture(cell.picture)}
                    <span>
                      <b>{cell.text}</b>
                      {cell.detail && <small>{cell.detail}</small>}
                      {cell.level !== undefined && <meter min={0} max={100} value={Math.round(cell.level * 100)} aria-hidden="true" />}
                    </span>
                  </div>
                </td>
              ))}
              <td>
                <Actions actions={row.actions} run={run} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}

function Board({ view, run }: { view: BoardView; run: Run }) {
  return (
    <div className="board">
      {view.lanes.map((lane) => (
        <section key={lane.label}>
          <h2>
            {lane.label} <span>{lane.cards.length}</span>
          </h2>
          {lane.actions && lane.cards.length > 1 && <Actions actions={lane.actions} run={run} />}
          {lane.cards.length === 0 && <p className="empty">{lane.empty}</p>}
          <ul>
            {lane.cards.map((card) => (
              <li key={card.recordID} data-tone={card.tone}>
                {card.picture && picture(card.picture)}
                <div>
                  <h3>{card.title}</h3>
                  <p>{card.body}</p>
                  <small>{card.meta}</small>
                  {card.actions.length > 0 && <Actions actions={card.actions} run={run} />}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

const hourHeight = 64;
const weekLength = 7;

function minutesOf(time: string): number {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

/** On a phone, the calendar shows one person at a time. */
function columnsOf<T extends { label: string }>(columns: T[], person: string, isNarrow: boolean): T[] {
  if (!isNarrow) {
    return columns;
  }
  return [columns.find((column) => column.label === person) ?? columns[0]].filter((column) => column !== undefined);
}

function Calendar({ view, run }: { view: CalendarView; run: Run }) {
  const [chosen, setChosen] = useState(() => view.days.find((day) => !day.closed)?.date);
  const [week, setWeek] = useState(0);
  const [person, setPerson] = useState("");
  const isNarrow = window.matchMedia("(max-width: 760px)").matches;
  const shown = view.days.slice(week * weekLength, (week + 1) * weekLength);
  const turn = (by: number) => {
    const first = view.days[(week + by) * weekLength];
    setWeek(week + by);
    setChosen(first?.date);
  };
  const day = view.days.find((entry) => entry.date === chosen) ?? view.days[0];
  const columns = columnsOf(day?.columns ?? [], person, isNarrow);
  const hours = Array.from({ length: view.hours.last - view.hours.first }, (_, index) => view.hours.first + index);
  return (
    <div className="calendar">
      <div className="calendar-top">
        <div className="days" role="group" aria-label={view.label}>
          <button type="button" aria-label="Previous week" disabled={week === 0} onClick={() => turn(-1)}>
            ‹
          </button>
          {shown.map((entry) => (
            <button key={entry.date} type="button" aria-pressed={entry.date === day?.date} onClick={() => setChosen(entry.date)}>
              {entry.label}
            </button>
          ))}
          <button type="button" aria-label="Next week" disabled={(week + 1) * weekLength >= view.days.length} onClick={() => turn(1)}>
            ›
          </button>
        </div>
        <Actions actions={columns.slice(0, 1).map((column) => column.add)} run={run} />
      </div>
      {day?.closed && <p className="empty">{day.closed}</p>}
      {isNarrow && day && day.columns.length > 1 && (
        <div className="days" role="group" aria-label="Whose calendar">
          {day.columns.map((column, index) => (
            <button key={column.label} type="button" aria-pressed={column.label === person || (index === 0 && !day.columns.some((entry) => entry.label === person))} onClick={() => setPerson(column.label)}>
              {column.label}
            </button>
          ))}
        </div>
      )}
      {day && !day.closed && (
        <div className="grid">
          <div className="hours">
            {hours.map((hour) => (
              <span key={hour} style={{ height: hourHeight }}>
                {hour}:00
              </span>
            ))}
          </div>
          {columns.map((column) => (
            <section key={column.label}>
              <h2>{column.label}</h2>
              <div className="lane" style={{ height: hours.length * hourHeight, backgroundSize: `100% ${hourHeight}px` }}>
                {column.entries.map((entry) => (
                  <Menu
                    key={entry.recordID}
                    actions={entry.actions}
                    run={run}
                    data-tone={entry.tone}
                    data-short={entry.minutes < 45 || undefined}
                    disabled={entry.actions.length === 0}
                    style={{ top: ((minutesOf(entry.start) - view.hours.first * 60) / 60) * hourHeight, height: (entry.minutes / 60) * hourHeight - 3 }}
                  >
                    <b>
                      {entry.start} {entry.title}
                    </b>
                    <span>{entry.detail}</span>
                  </Menu>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

export function ViewBody({ view, run, group, onGroup }: { view: OfficeView; run: Run; group: string; onGroup: (key: string) => void }) {
  if (view.kind === "table") {
    return <Table view={view} run={run} group={group} onGroup={onGroup} />;
  }
  if (view.kind === "board") {
    return <Board view={view} run={run} />;
  }
  return <Calendar key={view.key} view={view} run={run} />;
}

const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function Today({ attention, log, ask, undo, show, views }: { attention: Attention[]; log: LogEntry[]; ask: (question: string) => void; undo: (entry: LogEntry) => void; show: (key: string) => void; views: OfficeView[] }) {
  const nameOf = (key: string | undefined) => views.find((view) => view.key === key)?.label;
  return (
    <div className="today">
      <section>
        {attention.length === 0 && <p className="empty">Nothing needs your attention. Enjoy it.</p>}
        <ul className="attention">
          {attention.map((item) => (
            <li key={item.key} data-tone={item.tone}>
              <div>
                <h2>{item.title}</h2>
                <p>{item.detail}</p>
              </div>
              <div className="actions">
                {nameOf(item.view) && (
                  <button type="button" onClick={() => show(item.view ?? "")}>
                    Open {nameOf(item.view)}
                  </button>
                )}
                <button type="button" onClick={() => ask(item.question)}>
                  Ask the assistant
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>
      <section className="log">
        <h2>Activity</h2>
        {log.length === 0 && <p className="empty">Every approved change is written here, with the name of the person. It can be undone.</p>}
        <ul>
          {log.slice(0, 12).map((entry) => (
            <li key={entry.entryID} data-undone={entry.undone || undefined}>
              <p>
                {entry.undone && <b>Taken back. </b>}
                {entry.title}
              </p>
              <small>
                {entry.staffName}, {when.format(new Date(entry.at))}
              </small>
              {entry.undoable && !entry.undone && (
                <button type="button" onClick={() => undo(entry)}>
                  Undo
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
