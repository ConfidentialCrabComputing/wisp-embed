import { useRef, useState } from "react";
import type { DragEvent } from "react";
import type { Notice } from "./editorDock.js";
import { acceptedFiles, prepareUpload, uploadNotStored, uploadRefusal, uploadUnresolved } from "./knowledgeUpload.js";
import type { KnowledgeBase, KnowledgeFile, KnowledgeUpload, ManagementAPI, Outcome } from "./managementAPI.js";

export type ListRead = Outcome<KnowledgeBase> | { kind: "superseded" };

export interface KnowledgeTarget {
  api: ManagementAPI;
  assistantID: string;
}

type Phase = "waiting" | "busy" | "unknown" | "retry" | "unresolved" | "refused";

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
  onNotice: (notice: Notice | undefined) => void;
}

const phaseLabels: Record<Phase, string> = {
  waiting: "Waiting",
  busy: "Sending…",
  unknown: "Checking…",
  retry: "Not added",
  unresolved: "Not confirmed",
  refused: "Not added",
};

const phaseTexts: Partial<Record<Phase, string>> = { retry: uploadNotStored, unresolved: uploadUnresolved };

/**
 * Sends the chosen files one after another, each with a fileID made when it
 * is chosen. An unknown outcome never sends again by itself: after the batch
 * the list is read once, and the Member sends a file that it lacks again with
 * the same fileID, or checks the list again. A file that is stored leaves
 * this list, because the list of files shows it.
 */
export function KnowledgeUploadForm({ target, read, onUploaded, onNotice }: KnowledgeUploadFormProps) {
  const [items, setItems] = useState<Item[]>([]);
  const [isWorking, setIsWorking] = useState(false);
  const [isOver, setIsOver] = useState(false);
  const busy = useRef(false);
  const isLocked = isWorking || items.some((item) => item.phase === "unresolved");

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

  function drop(fileID: string): void {
    setItems((current) => current.filter((item) => item.fileID !== fileID));
  }

  async function reconcile(sentTo: KnowledgeTarget, unknown: Item[]): Promise<string[]> {
    for (const item of unknown) {
      patch(item.fileID, { phase: "unknown" });
    }
    const listed = await read(sentTo);
    if (listed.kind === "superseded" || target() !== sentTo) {
      return [];
    }
    const added: string[] = [];
    for (const item of unknown) {
      if (listed.kind !== "ok") {
        patch(item.fileID, { phase: "unresolved" });
      } else if (listed.value.files.some((file) => file.fileID === item.fileID)) {
        drop(item.fileID);
        added.push(item.name);
      } else {
        patch(item.fileID, { phase: "retry" });
      }
    }
    return added;
  }

  async function send(sentTo: KnowledgeTarget, chosen: Item[]): Promise<string[]> {
    const unknown: Item[] = [];
    const added: string[] = [];
    for (const item of chosen) {
      if (!item.upload) {
        continue;
      }
      patch(item.fileID, { phase: "busy" });
      const outcome = await sentTo.api.uploadFile(sentTo.assistantID, item.fileID, item.upload);
      if (target() !== sentTo) {
        return [];
      }
      if (outcome.kind === "unknown") {
        unknown.push(item);
        patch(item.fileID, { phase: "unknown" });
      } else if (outcome.kind === "ok") {
        drop(item.fileID);
        added.push(item.name);
        onUploaded(sentTo, outcome.value);
      } else {
        patch(item.fileID, { phase: "refused", message: uploadRefusal(outcome) });
      }
    }
    if (unknown.length > 0) {
      added.push(...(await reconcile(sentTo, unknown)));
    }
    return added;
  }

  async function run(work: (sentTo: KnowledgeTarget) => Promise<string[]>): Promise<void> {
    const sentTo = target();
    if (!sentTo || busy.current) {
      return;
    }
    busy.current = true;
    setIsWorking(true);
    onNotice(undefined);
    const added = await work(sentTo);
    busy.current = false;
    if (target() !== sentTo) {
      return;
    }
    setIsWorking(false);
    if (added.length === 1) {
      onNotice({ tone: "good", text: `Added ${added[0]}.` });
    }
    if (added.length > 1) {
      onNotice({ tone: "good", text: `Added ${added.length} files.` });
    }
  }

  async function add(files: File[]): Promise<void> {
    if (files.length === 0 || isLocked) {
      return;
    }
    await run(async (sentTo) => {
      const waiting = files.map((file): Item => ({ name: file.name, fileID: crypto.randomUUID(), phase: "waiting" }));
      setItems(waiting);
      const prepared = await Promise.all(files.map(prepareUpload));
      if (target() !== sentTo) {
        return [];
      }
      const chosen = waiting.map((item, index): Item => {
        const result = prepared[index];
        if (result?.kind === "ready") {
          return { ...item, upload: result.upload };
        }
        return { ...item, phase: "refused", message: result?.message };
      });
      setItems(chosen);
      return send(sentTo, chosen);
    });
  }

  function over(event: DragEvent): void {
    event.preventDefault();
    if (isLocked) {
      event.dataTransfer.dropEffect = "none";
      return;
    }
    setIsOver(true);
  }

  let label = "Choose files";
  if (isWorking) {
    label = "Adding…";
  }
  return (
    <div className="upload">
      <label
        className="drop-zone"
        data-over={isOver || undefined}
        data-locked={isLocked || undefined}
        onDragOver={over}
        onDragLeave={() => setIsOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setIsOver(false);
          void add([...event.dataTransfer.files]);
        }}
      >
        <input
          type="file"
          multiple
          aria-label="Files to upload"
          accept={acceptedFiles}
          disabled={isLocked}
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            void add(files);
          }}
        />
        <span className="drop-text">
          <strong>Drop files here</strong>
          <span>Text, Markdown or HTML, 5 MB each at most.</span>
        </span>
        <span className="cta-button">{label}</span>
      </label>
      {items.length > 0 && (
        <ul className="upload-list" aria-label="Files being added">
          {items.map((item) => (
            <li key={item.fileID}>
              <span>
                <strong>{item.name}</strong>
                <small>{item.message ?? phaseTexts[item.phase]}</small>
              </span>
              <span className="state-pill" data-state={item.phase}>
                {phaseLabels[item.phase]}
              </span>
              {item.phase === "retry" && (
                <button type="button" className="outline-button" aria-label={`Send ${item.name} again`} disabled={isWorking} onClick={() => void run((sentTo) => send(sentTo, [item]))}>
                  Send again
                </button>
              )}
              {item.phase === "unresolved" && (
                <button type="button" className="outline-button" aria-label={`Check ${item.name} again`} disabled={isWorking} onClick={() => void run((sentTo) => reconcile(sentTo, [item]))}>
                  Check again
                </button>
              )}
              {item.phase === "refused" && (
                <button type="button" className="plain-button" aria-label={`Hide ${item.name}`} onClick={() => drop(item.fileID)}>
                  Hide
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
