import { useEffect, useRef, useState } from "react";
import { KnowledgeFileTable } from "./knowledgeFileTable.js";
import { KnowledgeUploadForm } from "./knowledgeUploadForm.js";
import type { KnowledgeTarget, ListRead } from "./knowledgeUploadForm.js";
import type {
  KnowledgeBase,
  KnowledgeFile,
  ManagementAPI,
  Outcome,
} from "./managementAPI.js";
import { refusalMessage } from "./workspaceMessages.js";

export const pollMs = 2_000;

const finalStatuses = new Set([401, 403, 404]);

export interface KnowledgeBaseScreenProps {
  api: ManagementAPI;
  assistantID: string;
  assistantName: string | undefined;
  onEdit: () => void;
}

function deletionFailure(outcome: Outcome<void>): string {
  if (outcome.kind === "refused") {
    return refusalMessage(outcome);
  }
  return "The service did not delete the file.";
}

function afterUncertainDeletion(
  file: KnowledgeFile,
  listed: Outcome<KnowledgeBase>,
): string {
  if (listed.kind !== "ok") {
    return `We could not confirm whether ${file.name} was deleted, and the list could not be reloaded. Select Reload list to check.`;
  }
  if (listed.value.files.some((entry) => entry.fileID === file.fileID)) {
    return `We could not confirm the deletion of ${file.name}. The file is still in the list: delete it again if you want to remove it.`;
  }
  return `Deleted ${file.name}.`;
}

/**
 * Lists one Assistant's Knowledge Base files and reads the list again pollMs
 * after the previous read settles, while a file is indexing. Every result is
 * dropped once the screen leaves this API or Assistant, and a newer read
 * always wins over an older one.
 */
export function KnowledgeBaseScreen({
  api,
  assistantID,
  assistantName,
  onEdit,
}: KnowledgeBaseScreenProps) {
  const [files, setFiles] = useState<KnowledgeFile[]>();
  const [listFailed, setListFailed] = useState(false);
  const [message, setMessage] = useState<string>();
  const [listRefusal, setListRefusal] = useState<string>();
  const [confirming, setConfirming] = useState<string>();
  const [deleting, setDeleting] = useState<string>();
  const live = useRef<KnowledgeTarget>(undefined);
  const latest = useRef<KnowledgeFile[]>(undefined);
  const reads = useRef(0);
  const unresolved = useRef<KnowledgeFile>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    const target = { api, assistantID };
    live.current = target;
    void read(target);
    return () => {
      live.current = undefined;
      clearTimeout(timer.current);
    };
  }, [api, assistantID]);

  async function read(target: KnowledgeTarget): Promise<ListRead> {
    clearTimeout(timer.current);
    reads.current += 1;
    const request = reads.current;
    const outcome = await target.api.listFiles(target.assistantID);
    if (live.current !== target || reads.current !== request) {
      return { kind: "superseded" };
    }
    setListFailed(outcome.kind !== "ok");
    if (outcome.kind === "ok") {
      latest.current = outcome.value.files;
      setFiles(outcome.value.files);
      setListRefusal(undefined);
      settleDeletion(outcome);
    }
    if (outcome.kind === "refused") {
      setListRefusal(refusalMessage(outcome));
    }
    if (outcome.kind === "refused" && finalStatuses.has(outcome.status)) {
      return outcome;
    }
    if (latest.current?.some((file) => file.state === "indexing")) {
      timer.current = setTimeout(() => void read(target), pollMs);
    }
    return outcome;
  }

  function uploaded(target: KnowledgeTarget, file: KnowledgeFile): void {
    if (live.current !== target) {
      return;
    }
    const others = (latest.current ?? []).filter(
      (entry) => entry.fileID !== file.fileID,
    );
    latest.current = [file, ...others];
    setFiles(latest.current);
    void read(target);
  }

  function settleDeletion(listed: Outcome<KnowledgeBase>): void {
    const file = unresolved.current;
    if (file) {
      unresolved.current = undefined;
      setMessage(afterUncertainDeletion(file, listed));
    }
  }

  async function readLatest(target: KnowledgeTarget): Promise<ListRead> {
    let listed = await read(target);
    while (listed.kind === "superseded" && live.current === target) {
      listed = await read(target);
    }
    return listed;
  }

  async function remove(file: KnowledgeFile): Promise<void> {
    const target = live.current;
    if (!target || deleting) {
      return;
    }
    setConfirming(undefined);
    unresolved.current = undefined;
    setDeleting(file.fileID);
    setMessage(undefined);
    const outcome = await target.api.deleteFile(
      target.assistantID,
      file.fileID,
    );
    if (live.current !== target) {
      return;
    }
    const gone =
      outcome.kind === "ok" ||
      (outcome.kind === "refused" && outcome.error === "knowledgeFileNotFound");
    if (!gone && outcome.kind !== "unknown") {
      setDeleting(undefined);
      setMessage(deletionFailure(outcome));
      return;
    }
    const listed = await readLatest(target);
    if (listed.kind === "superseded") {
      return;
    }
    setDeleting(undefined);
    if (gone) {
      setMessage(`Deleted ${file.name}.`);
      return;
    }
    setMessage(afterUncertainDeletion(file, listed));
    if (listed.kind !== "ok") {
      unresolved.current = file;
    }
  }

  async function readAgain(): Promise<void> {
    const target = live.current;
    if (target) {
      await read(target);
    }
  }

  let list = <p className="muted">Loading files…</p>;
  if (files) {
    list = (
      <KnowledgeFileTable
        files={files}
        confirming={confirming}
        deleting={deleting}
        onAsk={setConfirming}
        onDelete={(file) => void remove(file)}
      />
    );
  } else if (listFailed) {
    list = <p className="muted">The files could not be loaded.</p>;
  }
  return (
    <section aria-label="Knowledge Base">
      <div className="editor-heading">
        <h2>Knowledge Base of {assistantName ?? "this Assistant"}</h2>
        <div className="actions">
          <button className="quiet" onClick={onEdit}>
            Edit Assistant
          </button>
          <button
            className="quiet"
            onClick={() => void readAgain()}
          >
            Reload list
          </button>
        </div>
      </div>
      <p className="muted">
        Upload text, Markdown or HTML files of at most 5 MB, one file at a time.
        The Console never shows the content of a file.
      </p>
      {message && (
        <p className="message" role="status">
          {message}
        </p>
      )}
      {listRefusal && (
        <p className="error" role="alert">
          {listRefusal}
        </p>
      )}
      <KnowledgeUploadForm
        target={() => live.current}
        read={readLatest}
        onUploaded={uploaded}
        onMessage={setMessage}
      />
      {listFailed && files && (
        <p className="muted">The list could not be refreshed.</p>
      )}
      {list}
    </section>
  );
}
