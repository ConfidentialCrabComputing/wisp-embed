import { useEffect, useRef } from "react";
import type { AssistantView } from "./consoleRoutes.js";
import { RefreshButton } from "./refresh.js";

const tabs: { view: AssistantView; label: string }[] = [
  { view: "instructions", label: "Instructions" },
  { view: "knowledgeBase", label: "Knowledge" },
  { view: "appearance", label: "Appearance" },
  { view: "sites", label: "Install" },
  { view: "settings", label: "Settings" },
];

export type TabMark = "unsaved" | "wrong";

const markTexts: Record<TabMark, string> = { unsaved: "not saved", wrong: "to correct" };

function AssistantTabs({ view, marks, isPublic, onSelect }: { view: AssistantView; marks: Partial<Record<AssistantView, TabMark>>; isPublic: boolean; onSelect: (view: AssistantView) => void }) {
  const row = useRef<HTMLElement>(null);
  useEffect(() => {
    const current = row.current?.querySelector<HTMLElement>("[aria-current]");
    if (row.current && current) {
      row.current.scrollLeft = current.offsetLeft - 48;
    }
  }, [view, marks[view]]);
  const shown = tabs.filter((tab) => isPublic || tab.view !== "appearance" || view === "appearance");
  return (
    <nav ref={row} className="assistant-tabs" aria-label="Assistant">
      {shown.map((tab) => {
        let page: "page" | undefined;
        if (tab.view === view) {
          page = "page";
        }
        const mark = marks[tab.view];
        return (
          <button key={tab.view} type="button" aria-current={page} data-mark={mark} onClick={() => onSelect(tab.view)}>
            {tab.label}
            {mark && <span className="visually-hidden">, {markTexts[mark]}</span>}
          </button>
        );
      })}
    </nav>
  );
}

export function AssistantHeading({ name, view, marks, isPublic, onSelect }: { name: string | undefined; view: AssistantView; marks: Partial<Record<AssistantView, TabMark>>; isPublic: boolean; onSelect: (view: AssistantView) => void }) {
  return (
    <header className="assistant-heading">
      <div>
        <h1>{name ?? "New Assistant"}</h1>
        <RefreshButton />
      </div>
      {name && <AssistantTabs view={view} marks={marks} isPublic={isPublic} onSelect={onSelect} />}
    </header>
  );
}
