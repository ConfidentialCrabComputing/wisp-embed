import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import type { Proposal } from "../contract.js";
import { ConnectorRefusal, createConnectorAPI } from "../staff/connectorAPI.js";
import { mountStaffPanel } from "../staff/mountStaffPanel.js";
import type { MountedPanel } from "../staff/mountStaffPanel.js";
import { ProposalCard } from "../staff/proposalCard.js";
import type { StaffPanelProps } from "../staff/staffPanel.js";
import { staffTexts } from "../staff/staffTexts.js";
import styles from "../staff/staff.css?inline";
import { officeAPI, officeBase } from "./officeAPI.js";
import type { OfficeAnswer, People } from "./officeAPI.js";
import { Today, ViewBody } from "./officeViews.js";
import type { Theme, ViewAction } from "./view.js";
import "./office.css";

const connector = createConnectorAPI({ base: officeBase });
const texts = staffTexts("en");
const refreshMs = 5000;
const toastMs = 9000;

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const read = () => setMatches(media.matches);
    media.addEventListener("change", read);
    return () => media.removeEventListener("change", read);
  }, [query]);
  return matches;
}

function themed(theme: Theme): CSSProperties {
  return {
    "--wisp-ink": theme.ink,
    "--wisp-paper": theme.paper,
    "--wisp-panel": theme.panel,
    "--wisp-accent": theme.accent,
    "--wisp-on-accent": theme.onAccent,
    "--wisp-line": theme.line,
    "--wisp-font": theme.font,
    "--wisp-title-font": theme.titleFont,
  } as CSSProperties;
}

function StaffSide(props: StaffPanelProps) {
  const element = useRef<HTMLDivElement>(null);
  const mounted = useRef<MountedPanel>(undefined);
  useEffect(() => {
    if (!element.current) {
      return;
    }
    mounted.current ??= mountStaffPanel(element.current, props);
    mounted.current.update(props);
  });
  return <div className="staff-side" ref={element} />;
}

/** A card opened from a button of the screen. It closes once decided, and the screen says what happened. */
function CardDialog({ proposal, onDecided, onClose }: { proposal: Proposal; onDecided: (proposal: Proposal) => void; onClose: () => void }) {
  const [decided, setDecided] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
    if (holder.current) {
      const shadow = holder.current.shadowRoot ?? holder.current.attachShadow({ mode: "open" });
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(styles);
      shadow.adoptedStyleSheets = [sheet];
      const root = createRoot(shadow);
      const settle = (next: Proposal) => {
        setDecided(true);
        if (next.state === "applied" || next.state === "refused") {
          dialog.current?.close();
        }
        onDecided(next);
      };
      root.render(<ProposalCard api={connector} texts={texts} proposal={proposal} onDecided={settle} />);
      return () => {
        setTimeout(() => root.unmount());
      };
    }
    return undefined;
  }, [proposal]);
  return (
    <dialog ref={dialog} onClose={onClose} aria-label={proposal.title}>
      <div ref={holder} />
      {decided && (
        <button type="button" onClick={() => dialog.current?.close()}>
          Close
        </button>
      )}
    </dialog>
  );
}

function ResetDialog({ shared, onClose, onReset }: { shared?: string; onClose: () => void; onReset: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} className="confirm" onClose={onClose} aria-label="Reset the example data">
      <h2>Start the example over?</h2>
      <p>Every change, request, message and order made here goes away.</p>
      {shared && <p>The {shared} shop starts over too: its prices, stock and orders. Products that you added there stay.</p>}
      <div className="actions">
        <button type="button" onClick={() => dialog.current?.close()}>
          Keep my data
        </button>
        <button
          type="button"
          onClick={() => {
            onReset();
            dialog.current?.close();
          }}
        >
          Start over
        </button>
      </div>
    </dialog>
  );
}

function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [people, setPeople] = useState<People>();
  const [chosen, setChosen] = useState("");
  useEffect(() => void officeAPI.people().then(setPeople), []);
  if (!people) {
    return null;
  }
  return (
    <main className="signin" style={themed(people.theme)}>
      <h1>{people.business}</h1>
      <p>Who is opening the back office?</p>
      <ul>
        {people.people.map((person) => (
          <li key={person.staffID}>
            <button
              type="button"
              disabled={chosen !== ""}
              onClick={() => {
                setChosen(person.staffID);
                void officeAPI.signIn(person.staffID).then(onSignedIn, () => setChosen(""));
              }}
            >
              <b>{person.name}</b>
              <span>{(chosen === person.staffID && "Opening…") || person.role}</span>
            </button>
          </li>
        ))}
      </ul>
      <small>Example site: choosing a name stands in for a password.</small>
    </main>
  );
}

function Office({ answer, reload, onSignedOut }: { answer: OfficeAnswer; reload: () => void; onSignedOut: () => void }) {
  const { office, assistant } = answer;
  const [shownKey, setShownKey] = useState(() => location.hash.slice(1));
  const [asked, setAsked] = useState<{ question: string; count: number }>();
  const docked = useMedia("(min-width: 1280px)");
  const [panelOpen, setPanelOpen] = useState(docked);
  const [menuOpen, setMenuOpen] = useState(false);
  const [toast, setToast] = useState<{ text: string; entryID?: string }>();
  const opener = useRef<HTMLButtonElement>(null);
  const covered = panelOpen && !docked;
  const [news, setNews] = useState<{ summary: string; count: number }>();
  const [card, setCard] = useState<Proposal>();
  const [problem, setProblem] = useState("");
  const [resetting, setResetting] = useState(false);
  const [group, setGroup] = useState("");
  const view = office.views.find((entry) => entry.key === shownKey);
  const show = (key: string) => {
    history.replaceState(null, "", `#${key}`);
    setShownKey(key);
    setMenuOpen(false);
    setProblem("");
  };
  const refused = (error: unknown) => {
    let message = "The back office did not answer. Try again.";
    if (error instanceof ConnectorRefusal) {
      message = texts.refusals[error.message] ?? error.message;
    }
    setProblem(message);
  };
  const changed = (summary: string) => {
    setNews((last) => ({ summary, count: (last?.count ?? 0) + 1 }));
    reload();
  };
  const ask = (question: string) => {
    setPanelOpen(true);
    setAsked((last) => ({ question, count: (last?.count ?? 0) + 1 }));
  };
  const run = (action: ViewAction) => {
    setProblem("");
    if (action.ask) {
      ask(action.ask);
      return;
    }
    if (action.show) {
      setGroup(action.show.group);
      show(action.show.view);
      return;
    }
    void connector.propose(action.tool, action.arguments).then(setCard, refused);
  };
  const undo = (entryID: string) => {
    setProblem("");
    setToast(undefined);
    void connector.undo(entryID).then((entry) => {
      changed(`undone: ${entry.title}`);
      setToast({ text: `Undone: ${entry.title}` });
    }, (error: unknown) => {
      refused(error);
      window.scrollTo({ top: 0 });
    });
  };
  const closePanel = () => {
    setPanelOpen(false);
    setTimeout(() => opener.current?.focus());
  };
  useEffect(() => {
    if (!covered) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closePanel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [covered]);
  useEffect(() => {
    if (!toast) {
      return;
    }
    const timer = setTimeout(() => setToast(undefined), toastMs);
    return () => clearTimeout(timer);
  }, [toast]);
  const openScreen = (args: Record<string, unknown>) => {
    const next = office.views.find((entry) => entry.key === args.screen);
    if (!next && args.screen !== "today") {
      throw new Error(`There is no such screen. Choose one of: today, ${office.views.map((entry) => entry.key).join(", ")}.`);
    }
    let groups: string[] = [];
    if (next?.kind === "table") {
      groups = next.groups?.map((entry) => entry.key) ?? [];
    }
    if (args.group !== undefined && groups.length > 0 && !groups.includes(String(args.group))) {
      throw new Error(`There is no such group. Choose one of: ${groups.join(", ")}.`);
    }
    return () => {
      if (args.group !== undefined) {
        setGroup(String(args.group));
      }
      show(next?.key ?? "");
      if (covered) {
        closePanel();
      }
    };
  };
  let title = "Today";
  let intro = "What needs a decision, most urgent first.";
  if (view) {
    title = view.label;
    intro = view.intro;
  }
  let screen = `You talk with ${office.staff.name}, ${office.staff.role} (person ID ${office.staff.staffID}). It is ${new Date().toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}.\nThe screen is "${title}" in the back office. ${intro}`;
  if (view?.kind === "table" && view.groups) {
    const chosen = view.groups.find((entry) => entry.key === group) ?? view.groups[0];
    screen += ` It shows ${chosen?.label ?? "nothing"} only (ID ${chosen?.key ?? ""}): a request that names nothing else is about it.`;
  }
  return (
    <div className="office" data-panel={(panelOpen && assistant && "open") || undefined} style={themed(office.business.theme)}>
      <nav aria-label="Back office" data-open={menuOpen || undefined} inert={covered}>
        <strong>{office.business.name}</strong>
        <button type="button" className="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
          {title}
        </button>
        <div className="views">
          <button type="button" aria-current={(!view && "page") || undefined} onClick={() => show("")}>
            Today {office.attention.length > 0 && <span>{office.attention.length}</span>}
          </button>
          {office.views.map((entry) => (
            <button key={entry.key} type="button" aria-current={(entry.key === view?.key && "page") || undefined} onClick={() => show(entry.key)}>
              {entry.label}
            </button>
          ))}
          <footer>
            <a href={office.business.siteURL} target="_blank" rel="noreferrer">
              See the site
            </a>
            <button type="button" onClick={() => setResetting(true)}>
              Reset the example data
            </button>
            <button type="button" onClick={() => void officeAPI.signOut().then(onSignedOut)}>
              {office.staff.name}. Not you?
            </button>
          </footer>
        </div>
      </nav>
      <main inert={covered}>
        <header>
          <div>
            <h1>{title}</h1>
            <p>{intro}</p>
          </div>
          {assistant && (
            <button ref={opener} type="button" className="ask" data-hidden={panelOpen || undefined} onClick={() => setPanelOpen(true)}>
              {assistant.name}
            </button>
          )}
        </header>
        {office.shared && !office.shared.connected && (
          <p className="shared" role="status">
            The {office.shared.name} shop does not answer. You see the last known data, and changes wait until it is back.
          </p>
        )}
        {problem && (
          <p className="refused" role="alert">
            {problem}
          </p>
        )}
        {view && <ViewBody view={view} run={run} group={group} onGroup={setGroup} />}
        {!view && <Today attention={office.attention} log={office.log} ask={ask} undo={(entry) => undo(entry.entryID)} show={show} views={office.views} />}
      </main>
      {assistant && panelOpen && (
        <aside aria-label={assistant.name} aria-modal={covered || undefined}>
          <StaffSide connection={{ base: officeBase }} service={{ serviceURL: assistant.serviceURL, assistantID: assistant.assistantID, verification: __VERIFICATION__ }} name={assistant.name} welcome={assistant.welcome} questions={assistant.questions} tools={assistant.tools} locale="en" screen={screen} quiet={!view} asked={asked} news={news} onClose={closePanel} takesFocus openScreen={openScreen} hasEdits={() => card !== undefined} onChanged={reload} />
        </aside>
      )}
      {toast && (
        <p className="toast" role="status">
          {toast.text}
          {toast.entryID && (
            <button type="button" onClick={() => undo(toast.entryID ?? "")}>
              Undo
            </button>
          )}
          <button type="button" aria-label="Close this message" onClick={() => setToast(undefined)}>
            ×
          </button>
        </p>
      )}
      {resetting && <ResetDialog shared={office.shared?.name} onClose={() => setResetting(false)} onReset={() => void officeAPI.reset().then(reload, refused)} />}
      {card && <CardDialog key={card.proposalID} proposal={card} onDecided={(decided) => {
            if (decided.state === "applied") {
              changed(decided.summary ?? decided.title);
              setToast({ text: `Done. ${decided.summary ?? decided.title}`, entryID: decided.undoable && decided.entryID || undefined });
            }
          }}
          onClose={() => setCard(undefined)} />}
    </div>
  );
}

function App() {
  const [answer, setAnswer] = useState<OfficeAnswer | "signedOut">();
  const reload = useCallback(() => void officeAPI.read().then(setAnswer, () => setAnswer("signedOut")), []);
  useEffect(reload, [reload]);
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        reload();
      }
    }, refreshMs);
    window.addEventListener("focus", reload);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", reload);
    };
  }, [reload]);
  if (answer === undefined) {
    return null;
  }
  if (answer === "signedOut") {
    return <SignIn onSignedIn={reload} />;
  }
  return <Office key={answer.office.staff.name} answer={answer} reload={reload} onSignedOut={() => setAnswer("signedOut")} />;
}

createRoot(document.getElementById("office") as HTMLElement).render(<App />);
