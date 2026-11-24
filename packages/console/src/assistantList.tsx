import type { Assistant, Model } from "./assistantForm.js";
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
}: AssistantListProps) {
  let list = assistants.map((assistant) => (
    <li key={assistant.assistantID}>
      <button
        className="assistant-row"
        disabled={saving}
        onClick={() => onOpen(assistant)}
        aria-current={selectedID === assistant.assistantID}
      >
        <strong>{assistant.document.name}</strong>
        <span>{modelLabel(models, assistant.document.model)}</span>
        <time dateTime={assistant.updatedAt}>
          Updated {new Date(assistant.updatedAt).toLocaleString()}
        </time>
      </button>
    </li>
  ));
  if (loadFailed) {
    list = [
      <li key="failed" className="muted">
        The Assistants could not be loaded.
      </li>,
    ];
  } else if (!loading && assistants.length === 0) {
    list = [
      <li key="empty" className="muted">
        No Assistants yet.
      </li>,
    ];
  }
  return (
    <aside>
      <div className="aside-heading">
        <h1>Assistants</h1>
        <button onClick={onNew} disabled={saving}>
          New Assistant
        </button>
      </div>
      <ul aria-label="Assistants">{list}</ul>
    </aside>
  );
}
