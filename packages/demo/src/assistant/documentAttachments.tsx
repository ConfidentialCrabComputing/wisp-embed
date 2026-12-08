import { useRef } from "react";
import type { ChangeEvent } from "react";
import type { DocumentDescription } from "@usewisp/embed-protocol/document";
import { InvalidDocument } from "@usewisp/embed-sdk/messageDocuments";
import type {
  InvalidDocumentReason,
  PreparedDocument,
} from "@usewisp/embed-sdk/messageDocuments";

const reasonLabels: Record<InvalidDocumentReason, string> = {
  documentsNotAccepted: "This assistant doesn't take documents.",
  documentTooLarge: "This document is too large.",
  documentNameNotAllowed: "This file name can't be used.",
  unsupportedDocument: "Use a PDF, Word, Excel, PowerPoint or text file.",
  legacyOffice: "Save it as .docx, .xlsx or .pptx first.",
  protectedOffice: "Remove the file's password first.",
  tooManyDocuments: "Too many documents for one message.",
  documentOfAnotherConversation:
    "This document belongs to another conversation.",
};

export function documentProblem(error: unknown): string {
  if (error instanceof InvalidDocument) {
    return reasonLabels[error.reason];
  }
  return "The document couldn't be added.";
}

const accepted = ".pdf,.docx,.xlsx,.pptx,.txt,.md,.csv";

export function DocumentButton({
  disabled,
  onFiles,
}: {
  disabled: boolean;
  onFiles: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const picked = (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = Array.from(event.target.files ?? []);
    event.target.value = "";
    onFiles(chosen);
  };
  return (
    <>
      <input
        ref={input}
        type="file"
        className="wisp-file-input"
        aria-label="Documents to attach"
        tabIndex={-1}
        multiple
        accept={accepted}
        onChange={picked}
      />
      <button
        type="button"
        className="wisp-attach"
        aria-label="Attach a document"
        title="Attach a document"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <svg
          viewBox="0 0 24 24"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
          <path d="M14 3v5h5" />
        </svg>
      </button>
    </>
  );
}

function detail(description: DocumentDescription): string {
  if (!description.readable) {
    return "No text could be read";
  }
  if (description.pageCount === 1) {
    return "1 page";
  }
  if (description.pageCount !== undefined) {
    return `${description.pageCount} pages`;
  }
  return `${description.characters.toLocaleString("en")} characters`;
}

export function PendingDocuments({
  documents,
  reading,
  onRemove,
}: {
  documents: PreparedDocument[];
  reading: string[];
  onRemove: (document: PreparedDocument) => void;
}) {
  if (documents.length === 0 && reading.length === 0) {
    return null;
  }
  return (
    <div className="wisp-documents">
      {documents.map((document) => (
        <span
          key={document.documentID}
          className="wisp-document"
          data-unreadable={!document.description.readable || undefined}
        >
          <strong>{document.description.name}</strong>
          <small>{detail(document.description)}</small>
          <button
            type="button"
            aria-label={`Remove ${document.description.name}`}
            onClick={() => onRemove(document)}
          >
            ×
          </button>
        </span>
      ))}
      {reading.map((name, index) => (
        <span
          key={`${name}-${index}`}
          className="wisp-document"
          aria-busy="true"
        >
          <strong>{name}</strong>
          <small>Reading…</small>
        </span>
      ))}
    </div>
  );
}

export function MessageDocuments({
  documents,
}: {
  documents: readonly DocumentDescription[];
}) {
  if (documents.length === 0) {
    return null;
  }
  return (
    <div className="wisp-message-documents">
      {documents.map((document) => (
        <span key={document.documentID} className="wisp-document-chip">
          {document.name}
        </span>
      ))}
    </div>
  );
}
