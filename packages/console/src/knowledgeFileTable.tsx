import { formatCount, formatDay } from "./formatting.js";
import { hasNoUsableText, sizeLabel } from "./knowledgeUpload.js";
import type { KnowledgeFile } from "./managementAPI.js";

type FileState = KnowledgeFile["state"] | "empty";

const stateLabels: Record<FileState, string> = {
  indexing: "Reading…",
  indexed: "Ready",
  failed: "Could not be read",
  empty: "No text found",
};

const problems: Partial<Record<FileState, string>> = {
  failed: "The Assistant cannot use it. Delete it, then add a corrected file.",
  empty: "The Assistant cannot use this file.",
};

export interface KnowledgeFileTableProps {
  files: KnowledgeFile[];
  deleting: string | undefined;
  onDelete: (file: KnowledgeFile) => void;
}

function stateOf(file: KnowledgeFile): FileState {
  if (hasNoUsableText(file)) {
    return "empty";
  }
  return file.state;
}

function passages(file: KnowledgeFile): string {
  if (file.state !== "indexed") {
    return "";
  }
  if (file.passageCount === 1) {
    return ", 1 passage";
  }
  return `, ${formatCount(file.passageCount)} passages`;
}

export function KnowledgeFileTable({ files, deleting, onDelete }: KnowledgeFileTableProps) {
  if (files.length === 0) {
    return (
      <div className="empty-state">
        <strong>No files yet</strong>
        <p>Good first files: opening hours, delivery and returns, the questions people ask most.</p>
      </div>
    );
  }
  return (
    <table className="file-table" aria-label="Knowledge Base files">
      <thead className="visually-hidden">
        <tr>
          <th>File</th>
          <th>State</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        {files.map((file) => {
          const state = stateOf(file);
          let label = "Delete";
          if (deleting === file.fileID) {
            label = "Deleting…";
          }
          return (
            <tr key={file.fileID}>
              <td>
                <strong>{file.name}</strong>
                <small>
                  {sizeLabel(file.bytes)}
                  {passages(file)}, added <time dateTime={file.createdAt}>{formatDay(file.createdAt)}</time>
                </small>
                {problems[state] && <small>{problems[state]}</small>}
              </td>
              <td>
                <span className="state-pill" data-state={state}>
                  {stateLabels[state]}
                </span>
              </td>
              <td>
                <button type="button" className="danger-text" aria-label={`Delete ${file.name}`} disabled={deleting !== undefined} onClick={() => onDelete(file)}>
                  {label}
                </button>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
