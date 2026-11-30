import { useRef, useState } from "react";
import {
  acceptedFiles,
  prepareUpload,
  uploadNotStored,
  uploadedMessage,
  uploadRefusal,
  uploadUnresolved,
} from "./knowledgeUpload.js";
import type {
  KnowledgeBase,
  KnowledgeFile,
  KnowledgeUpload,
  ManagementAPI,
  Outcome,
} from "./managementAPI.js";

export type ListRead = Outcome<KnowledgeBase> | { kind: "superseded" };

export interface KnowledgeTarget {
  api: ManagementAPI;
  assistantID: string;
}

interface Selected {
  upload: KnowledgeUpload;
  fileID: string;
  phase: "ready" | "retry" | "busy" | "unresolved";
}

export interface KnowledgeUploadFormProps {
  target: () => KnowledgeTarget | undefined;
  read: (target: KnowledgeTarget) => Promise<ListRead>;
  onUploaded: (target: KnowledgeTarget, file: KnowledgeFile) => void;
  onMessage: (message: string | undefined) => void;
}

/**
 * Sends one selected file with a fileID chosen when the file is selected. An
 * unknown outcome never sends again by itself: the list is read, and the
 * Member retries with the same fileID or checks the list again.
 */
export function KnowledgeUploadForm({
  target,
  read,
  onUploaded,
  onMessage,
}: KnowledgeUploadFormProps) {
  const [selected, setSelected] = useState<Selected>();
  const busy = useRef(false);
  const selections = useRef(0);
  const input = useRef<HTMLInputElement>(null);

  function clearSelection(): void {
    setSelected(undefined);
    if (input.current) {
      input.current.value = "";
    }
  }

  async function choose(file: File | undefined): Promise<void> {
    const chosenFor = target();
    if (!file || !chosenFor) {
      return;
    }
    selections.current += 1;
    const selection = selections.current;
    setSelected(undefined);
    onMessage(undefined);
    const prepared = await prepareUpload(file);
    if (target() !== chosenFor || selections.current !== selection) {
      return;
    }
    if (prepared.kind === "refused") {
      clearSelection();
      onMessage(prepared.message);
      return;
    }
    setSelected({
      upload: prepared.upload,
      fileID: crypto.randomUUID(),
      phase: "ready",
    });
  }

  async function reconcile(
    sentTo: KnowledgeTarget,
    { upload, fileID }: Selected,
  ): Promise<void> {
    setSelected({ upload, fileID, phase: "busy" });
    const listed = await read(sentTo);
    if (listed.kind === "superseded" || target() !== sentTo) {
      return;
    }
    if (listed.kind !== "ok") {
      setSelected({ upload, fileID, phase: "unresolved" });
      onMessage(uploadUnresolved);
      return;
    }
    if (listed.value.files.some((file) => file.fileID === fileID)) {
      clearSelection();
      onMessage(`The service confirmed the upload of ${upload.name}.`);
      return;
    }
    setSelected({ upload, fileID, phase: "retry" });
    onMessage(uploadNotStored);
  }

  async function send(
    sentTo: KnowledgeTarget,
    chosen: Selected,
  ): Promise<void> {
    setSelected({ ...chosen, phase: "busy" });
    const outcome = await sentTo.api.uploadFile(
      sentTo.assistantID,
      chosen.fileID,
      chosen.upload,
    );
    if (target() !== sentTo) {
      return;
    }
    if (outcome.kind === "unknown") {
      await reconcile(sentTo, chosen);
      return;
    }
    clearSelection();
    if (outcome.kind === "ok") {
      onMessage(uploadedMessage(outcome.value));
      onUploaded(sentTo, outcome.value);
      return;
    }
    onMessage(uploadRefusal(outcome));
  }

  async function run(
    work: (sentTo: KnowledgeTarget, chosen: Selected) => Promise<void>,
  ): Promise<void> {
    const sentTo = target();
    if (!sentTo || !selected || busy.current) {
      return;
    }
    busy.current = true;
    onMessage(undefined);
    await work(sentTo, selected);
    busy.current = false;
  }

  const phase = selected?.phase;
  let label = "Upload";
  if (phase === "retry") {
    label = "Upload again";
  } else if (phase === "busy") {
    label = "Uploading…";
  }
  let chosenName = "No file chosen";
  if (selected) {
    chosenName = selected.upload.name;
  }
  return (
    <div className="upload-card">
      <span className="upload-label">File to upload</span>
      <div>
        <label className="file-input">
          <input
            ref={input}
            type="file"
            aria-label="File to upload"
            accept={acceptedFiles}
            disabled={phase === "busy" || phase === "unresolved"}
            onChange={(event) => void choose(event.target.files?.[0])}
          />
          <span className="outline-button">Choose file</span>
          <span>{chosenName}</span>
        </label>
        <button
          type="button"
          className="cta-button"
          disabled={phase !== "ready" && phase !== "retry"}
          onClick={() => void run(send)}
        >
          {label}
        </button>
        {phase === "unresolved" && (
          <button
            type="button"
            className="quiet"
            onClick={() => void run(reconcile)}
          >
            Check again
          </button>
        )}
      </div>
    </div>
  );
}
