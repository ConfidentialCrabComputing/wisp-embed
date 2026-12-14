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

type Phase =
  "ready" | "busy" | "unknown" | "retry" | "unresolved" | "done" | "refused";

interface Item {
  name: string;
  fileID: string;
  upload?: KnowledgeUpload;
  phase: Phase;
  message?: string;
}

export interface KnowledgeUploadFormProps {
  target: () => KnowledgeTarget | undefined;
  read: (target: KnowledgeTarget) => Promise<ListRead>;
  onUploaded: (target: KnowledgeTarget, file: KnowledgeFile) => void;
  onMessage: (message: string | undefined) => void;
}

const statusOf: Partial<Record<Phase, string>> = {
  ready: "Ready to upload",
  busy: "Uploading…",
  unknown: "Checking…",
  retry: uploadNotStored,
  unresolved: uploadUnresolved,
};

/**
 * Sends the selected files one after another, each with a fileID chosen when
 * it is selected. An unknown outcome never sends again by itself: after the
 * batch the list is read once, and the Member retries the files it lacks with
 * the same fileIDs, or checks the list again.
 */
export function KnowledgeUploadForm({
  target,
  read,
  onUploaded,
  onMessage,
}: KnowledgeUploadFormProps) {
  const [items, setItems] = useState<Item[]>([]);
  const busy = useRef(false);
  const selections = useRef(0);

  function patch(fileID: string, change: Partial<Item>): void {
    setItems((current) =>
      current.map((item) => {
        if (item.fileID !== fileID) {
          return item;
        }
        return { ...item, ...change };
      }),
    );
  }

  async function choose(files: File[]): Promise<void> {
    const chosenFor = target();
    if (files.length === 0 || !chosenFor) {
      return;
    }
    selections.current += 1;
    const selection = selections.current;
    setItems([]);
    onMessage(undefined);
    const prepared = await Promise.all(files.map(prepareUpload));
    if (target() !== chosenFor || selections.current !== selection) {
      return;
    }
    setItems(
      prepared.map((result, index): Item => {
        const name = files[index]?.name ?? "";
        const fileID = crypto.randomUUID();
        if (result.kind === "refused") {
          return { name, fileID, phase: "refused", message: result.message };
        }
        return { name, fileID, upload: result.upload, phase: "ready" };
      }),
    );
  }

  async function reconcile(
    sentTo: KnowledgeTarget,
    unknown: Item[],
  ): Promise<void> {
    for (const item of unknown) {
      patch(item.fileID, { phase: "unknown" });
    }
    const listed = await read(sentTo);
    if (listed.kind === "superseded" || target() !== sentTo) {
      return;
    }
    for (const item of unknown) {
      if (listed.kind !== "ok") {
        patch(item.fileID, { phase: "unresolved" });
      } else if (listed.value.files.some((f) => f.fileID === item.fileID)) {
        patch(item.fileID, {
          phase: "done",
          message: `The service confirmed the upload of ${item.name}.`,
        });
      } else {
        patch(item.fileID, { phase: "retry" });
      }
    }
  }

  async function send(sentTo: KnowledgeTarget, chosen: Item[]): Promise<void> {
    const unknown: Item[] = [];
    for (const item of chosen) {
      if (!item.upload) {
        continue;
      }
      patch(item.fileID, { phase: "busy" });
      const outcome = await sentTo.api.uploadFile(
        sentTo.assistantID,
        item.fileID,
        item.upload,
      );
      if (target() !== sentTo) {
        return;
      }
      if (outcome.kind === "unknown") {
        unknown.push(item);
        patch(item.fileID, { phase: "unknown" });
      } else if (outcome.kind === "ok") {
        patch(item.fileID, {
          phase: "done",
          message: uploadedMessage(outcome.value),
        });
        onUploaded(sentTo, outcome.value);
      } else {
        patch(item.fileID, {
          phase: "refused",
          message: uploadRefusal(outcome),
        });
      }
    }
    if (unknown.length > 0) {
      await reconcile(sentTo, unknown);
    }
  }

  async function run(
    phases: Phase[],
    work: (sentTo: KnowledgeTarget, chosen: Item[]) => Promise<void>,
  ): Promise<void> {
    const sentTo = target();
    const chosen = items.filter((item) => phases.includes(item.phase));
    if (!sentTo || chosen.length === 0 || busy.current) {
      return;
    }
    busy.current = true;
    onMessage(undefined);
    await work(sentTo, chosen);
    busy.current = false;
  }

  const has = (phase: Phase) => items.some((item) => item.phase === phase);
  const working = has("busy") || has("unknown");
  const locked = working || has("unresolved");
  let label = "Upload";
  if (working) {
    label = "Uploading…";
  } else if (has("retry") && !has("ready")) {
    label = "Upload again";
  }
  let chosenName = "No file chosen";
  if (items.length === 1) {
    chosenName = items[0]?.name ?? "";
  } else if (items.length > 1) {
    chosenName = `${items.length} files chosen`;
  }
  return (
    <div className="upload-card">
      <span className="upload-label">Files to upload</span>
      <div>
        <label className="file-input">
          <input
            type="file"
            multiple
            aria-label="Files to upload"
            accept={acceptedFiles}
            disabled={locked}
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              // Cleared so that choosing the same file again is a change.
              event.target.value = "";
              void choose(files);
            }}
          />
          <span className="outline-button">Choose files</span>
          <span>{chosenName}</span>
        </label>
        <button
          type="button"
          className="cta-button"
          disabled={locked || (!has("ready") && !has("retry"))}
          onClick={() => void run(["ready", "retry"], send)}
        >
          {label}
        </button>
        {has("unresolved") && !working && (
          <button
            type="button"
            className="quiet"
            onClick={() => void run(["unresolved"], reconcile)}
          >
            Check again
          </button>
        )}
      </div>
      {items.length > 0 && (
        <ul className="upload-list" aria-label="Chosen files">
          {items.map((item) => (
            <li key={item.fileID} className={`upload-${item.phase}`}>
              <span className="upload-name">{item.name}</span>
              <span>{item.message ?? statusOf[item.phase]}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
