import { useEffect, useRef, useState } from "react";
import { ConfirmModal } from "./confirmModal.js";
import type { Notice } from "./editorDock.js";
import { formatCount } from "./formatting.js";
import { sizeLabel } from "./knowledgeUpload.js";
import { useOnRefresh } from "./refresh.js";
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
  onNotice: (notice: Notice | undefined) => void;
}

function listSummary(files: KnowledgeFile[]): string {
  if (files.length === 0) {
    return "Room for 1,000 files and 50 MB";
  }
  const size = sizeLabel(files.reduce((sum, file) => sum + file.bytes, 0));
  if (files.length === 1) {
    return `1 file, ${size} of 50 MB`;
  }
  return `${formatCount(files.length)} files, ${size} of 50 MB`;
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
): Notice {
  if (listed.kind !== "ok") {
    return { tone: "bad", text: `We could not confirm whether ${file.name} was deleted, and the list could not be reloaded. Select Refresh to check.` };
  }
  if (listed.value.files.some((entry) => entry.fileID === file.fileID)) {
    return { tone: "bad", text: `We could not confirm the deletion of ${file.name}. The file is still in the list: delete it again if you want to remove it.` };
  }
  return { tone: "good", text: `Deleted ${file.name}.` };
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
  onNotice,
}: KnowledgeBaseScreenProps) {
  const [files, setFiles] = useState<KnowledgeFile[]>();
  const [listFailed, setListFailed] = useState(false);
  const [listRefusal, setListRefusal] = useState<string>();
  const [asking, setAsking] = useState<KnowledgeFile>();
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
      onNotice(afterUncertainDeletion(file, listed));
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
    unresolved.current = undefined;
    setDeleting(file.fileID);
    onNotice(undefined);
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
      onNotice({ tone: "bad", text: deletionFailure(outcome) });
      return;
    }
    const listed = await readLatest(target);
    if (listed.kind === "superseded") {
      return;
    }
    setDeleting(undefined);
    if (gone) {
      onNotice({ tone: "good", text: `Deleted ${file.name}.` });
      return;
    }
    onNotice(afterUncertainDeletion(file, listed));
    if (listed.kind !== "ok") {
      unresolved.current = file;
    }
  }

  useOnRefresh(() => void readAgain());

  async function readAgain(): Promise<void> {
    const target = live.current;
    if (target) {
      await read(target);
    }
  }

  let list = <div className="placeholder" role="status" aria-label="Loading files" />;
  let summary = "";
  if (files) {
    list = <KnowledgeFileTable files={files} deleting={deleting} onDelete={setAsking} />;
    summary = listSummary(files);
  } else if (listFailed) {
    list = <p className="empty-state">The files could not be loaded.</p>;
  }
  return (
    <section className="assistant-tab" aria-label="Knowledge Base">
      <div className="page-intro">
        <h2>What it knows</h2>
        <p>It looks for its answers in these files. This Console never shows what is inside them.</p>
      </div>
      <KnowledgeUploadForm target={() => live.current} read={readLatest} onUploaded={uploaded} onNotice={onNotice} />
      <div className="list-block">
        <p className="list-status">
          {!listRefusal && !(listFailed && files) && summary}
          {listRefusal && (
            <span className="list-problem" role="alert">
              {listRefusal}
            </span>
          )}
          {listFailed && files && !listRefusal && <span className="list-problem">The list could not be refreshed.</span>}
        </p>
        {list}
      </div>
      {asking && (
        <ConfirmModal
          title={`Delete ${asking.name}?`}
          text="The Assistant stops using it at once. You can add it again later."
          actionLabel="Delete"
          failure="It was not deleted."
          onConfirm={async () => void remove(asking)}
          onClose={() => setAsking(undefined)}
        />
      )}
    </section>
  );
}
