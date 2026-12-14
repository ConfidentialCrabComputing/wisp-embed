import { formatCount, formatDateTime } from "./formatting.js";
import { sizeLabel } from "./knowledgeUpload.js";
import type { KnowledgeFile } from "./managementAPI.js";

const stateLabels: Record<KnowledgeFile["state"], string> = {
  indexing: "Indexing",
  indexed: "Indexed",
  failed: "Indexing failed",
};

export interface KnowledgeFileTableProps {
  files: KnowledgeFile[];
  confirming: string | undefined;
  deleting: string | undefined;
  onAsk: (fileID: string | undefined) => void;
  onDelete: (file: KnowledgeFile) => void;
}

function FileActions({
  file,
  confirming,
  deleting,
  onAsk,
  onDelete,
}: Omit<KnowledgeFileTableProps, "files"> & { file: KnowledgeFile }) {
  if (confirming === file.fileID) {
    return (
      <div className="actions">
        <span>Delete {file.name}?</span>
        <button
          type="button"
          className="danger-solid"
          onClick={() => onDelete(file)}
        >
          Confirm delete
        </button>
        <button
          type="button"
          className="secondary-button"
          onClick={() => onAsk(undefined)}
        >
          Cancel
        </button>
      </div>
    );
  }
  let label = "Delete";
  if (deleting === file.fileID) {
    label = "Deleting…";
  }
  return (
    <button
      type="button"
      className="quiet"
      aria-label={`Delete ${file.name}`}
      disabled={deleting !== undefined}
      onClick={() => onAsk(file.fileID)}
    >
      {label}
    </button>
  );
}

function FileState({ file }: { file: KnowledgeFile }) {
  if (file.state === "indexed" && file.passageCount === 0) {
    return (
      <td className="state-empty">
        No usable text{" "}
        <small className="state-note">The Assistant cannot use this file.</small>
      </td>
    );
  }
  return <td className={`state-${file.state}`}>{stateLabels[file.state]}</td>;
}

function PassageCount({ file }: { file: KnowledgeFile }) {
  let passages = "—";
  if (file.state === "indexed") {
    passages = formatCount(file.passageCount);
  }
  return (
    <td className="number passage-count">
      <span className="mobile-label">Passages </span>
      {passages}
    </td>
  );
}

export function KnowledgeFileTable(props: KnowledgeFileTableProps) {
  if (props.files.length === 0) {
    return <p className="helper-text">No files yet.</p>;
  }
  return (
    <table className="knowledge-table" aria-label="Knowledge Base files">
      <thead>
        <tr>
          <th>Name</th>
          <th className="number">Size</th>
          <th>Uploaded</th>
          <th>State</th>
          <th className="number">Passages</th>
          <th>
            <span className="visually-hidden">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {props.files.map((file) => (
          <tr key={file.fileID}>
            <td>{file.name}</td>
            <td className="number">{sizeLabel(file.bytes)}</td>
            <td>
              <time dateTime={file.createdAt}>
                {formatDateTime(file.createdAt)}
              </time>
            </td>
            <FileState file={file} />
            <PassageCount file={file} />
            <td>
              <FileActions file={file} {...props} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
