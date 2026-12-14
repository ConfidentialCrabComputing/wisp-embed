import type { ReactNode } from "react";
import type { Assistant } from "./assistantForm.js";
import plusIcon from "./icons/plus.svg";

export interface AssistantListProps {
  assistants: Assistant[];
  selectedID: string | undefined;
  loading: boolean;
  loadFailed: boolean;
  saving: boolean;
  onOpen: (assistant: Assistant) => void;
  onNew: () => void;
  onRetry: () => void;
}

/** The Assistants of the Organization by name, shown under the Assistants item of the sidebar. */
export function AssistantList({
  assistants,
  selectedID,
  loading,
  loadFailed,
  saving,
  onOpen,
  onNew,
  onRetry,
}: AssistantListProps) {
  let list = assistants.map((assistant) => (
    <li key={assistant.assistantID}>
      <button
        className="assistant-row"
        title={assistant.document.name}
        disabled={saving}
        onClick={() => onOpen(assistant)}
        aria-current={selectedID === assistant.assistantID}
      >
        {assistant.document.name}
      </button>
    </li>
  ));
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
  if (listNote) {
    list = [
      <li
        key="note"
        className={(loading && !loadFailed && "muted loading") || "muted"}
      >
        {listNote}
      </li>,
    ];
  }
  return (
    <>
      <button
        className="nav-add"
        aria-label="New Assistant"
        title="New Assistant"
        onClick={onNew}
        disabled={saving}
      >
        <img src={plusIcon} alt="" />
      </button>
      <ul className="assistant-nav" aria-label="Assistants">
        {list}
      </ul>
    </>
  );
}
