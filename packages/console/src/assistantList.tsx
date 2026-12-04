import type { ReactNode } from "react";
import type { Assistant, Model } from "./assistantForm.js";
import { formatDateTime } from "./formatting.js";
import { modelLabel } from "./modelLabels.js";

export interface AssistantListProps {
  assistants: Assistant[];
  models: Model[];
  selectedID: string | undefined;
  loading: boolean;
  loadFailed: boolean;
  saving: boolean;
  onOpen: (assistant: Assistant) => void;
  onNew: () => void;
  onRetry: () => void;
}

export function AssistantList({
  assistants,
  models,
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
        <strong>{assistant.document.name}</strong>
        <span>{modelLabel(models, assistant.document.model)}</span>
        <time dateTime={assistant.updatedAt}>
          Updated {formatDateTime(assistant.updatedAt)}
        </time>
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
    <aside>
      <div className="aside-heading">
        <h1>Assistants</h1>
        <button className="outline-button" onClick={onNew} disabled={saving}>
          New Assistant
        </button>
      </div>
      <ul aria-label="Assistants">{list}</ul>
    </aside>
  );
}
