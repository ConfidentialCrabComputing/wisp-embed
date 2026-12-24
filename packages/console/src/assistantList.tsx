import type { ReactNode } from "react";
import type { Installation } from "@usewisp/embed-protocol/installation";
import type { Assistant } from "./assistantForm.js";
import { hostOf } from "./connectRequest.js";
import plusIcon from "./icons/plus.svg";
import { siteState } from "./siteState.js";

export interface AssistantListProps {
  assistants: Assistant[];
  installations?: Installation[];
  selectedID: string | undefined;
  loading: boolean;
  loadFailed: boolean;
  saving: boolean;
  onOpen: (assistant: Assistant) => void;
  onNew: () => void;
  onRetry: () => void;
}

/** The addresses of an Assistant, when another one has the same name. */
function distinction(assistant: Assistant, all: Assistant[]): string {
  const { name, allowedOrigins } = assistant.document;
  if (!all.some((entry) => entry.document.name === name && entry.assistantID !== assistant.assistantID)) {
    return "";
  }
  return allowedOrigins.map(hostOf).join(", ");
}

const groups = [
  { title: "For site visitors", isPublic: true },
  { title: "For people who sign in", isPublic: false },
];

/** The Assistants of the Organization by who they are for, shown under the Assistants item of the sidebar. A dot marks the ones that answer on a site now. */
export function AssistantList({ assistants, installations = [], selectedID, loading, loadFailed, saving, onOpen, onNew, onRetry }: AssistantListProps) {
  const isLive = (assistant: Assistant) => installations.some((site) => site.assistantID === assistant.assistantID && siteState(site, assistant) === "live");
  const rows = groups.flatMap(({ title, isPublic }) => {
    const members = assistants.filter((assistant) => (assistant.document.access === "noBackend") === isPublic);
    if (members.length === 0) {
      return [];
    }
    return [
      <li key={title} className="assistant-group">
        {title}
      </li>,
      ...members.map((assistant) => (
        <li key={assistant.assistantID}>
          <button className="assistant-row" disabled={saving} onClick={() => onOpen(assistant)} aria-current={selectedID === assistant.assistantID}>
            <span>
              {assistant.document.name}
              {distinction(assistant, assistants) && <small>{distinction(assistant, assistants)}</small>}
            </span>
            {isLive(assistant) && (
              <i title="Live on a site">
                <span className="visually-hidden">Live</span>
              </i>
            )}
          </button>
        </li>
      )),
    ];
  });
  let listNote: ReactNode;
  if (loadFailed) {
    listNote = (
      <>
        The Assistants could not be loaded.{" "}
        <button onClick={onRetry}>Retry</button>
      </>
    );
  } else if (loading) {
    listNote = "Loading…";
  } else if (assistants.length === 0) {
    listNote = "No Assistants yet.";
  }
  return (
    <>
      <button className="nav-add" aria-label="New Assistant" title="New Assistant" onClick={onNew} disabled={saving}>
        <img src={plusIcon} alt="" />
      </button>
      <ul className="assistant-nav" aria-label="Assistants">
        {!listNote && rows}
        {listNote && <li className={(loading && !loadFailed && "muted loading") || "muted"}>{listNote}</li>}
      </ul>
    </>
  );
}
