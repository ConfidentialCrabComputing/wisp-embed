import { useRef, useState } from "react";
import { useConnecting } from "./connectRequest.js";

export interface KeyToSave {
  fileName: string;
  pem: string;
}

let generations = 0;

export function nextGenerationID(): number {
  generations += 1;
  return generations;
}

export interface Generation<T> {
  value: T;
  generationID: number;
}

/*
 * Holds generated keys with a generation ID. A ref refuses a second
 * generation while one runs, and the "saved" confirmation belongs to one
 * generation only, so a newer generation is never sent on an older
 * confirmation.
 */
export function useGeneration<T>() {
  const busy = useRef(false);
  const [generating, setGenerating] = useState(false);
  const [current, setCurrent] = useState<Generation<T>>();
  const [savedFor, setSavedFor] = useState<number>();

  async function generate(make: () => Promise<T>): Promise<void> {
    if (busy.current) {
      return;
    }
    busy.current = true;
    setGenerating(true);
    try {
      const value = await make();
      setCurrent({ value, generationID: nextGenerationID() });
    } finally {
      busy.current = false;
      setGenerating(false);
    }
  }

  function setSaved(saved: boolean): void {
    if (saved && current) {
      setSavedFor(current.generationID);
      return;
    }
    setSavedFor(undefined);
  }

  return {
    current,
    generating,
    generate,
    clear: () => setCurrent(undefined),
    saved: current !== undefined && savedFor === current.generationID,
    setSaved,
  };
}

export function downloadFile(fileName: string, text: string): void {
  const url = URL.createObjectURL(
    new Blob([text], { type: "application/x-pem-file" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

/*
 * Asks to download each generated file, then to confirm. The downloads count
 * only for the generation they were made in, and the confirmation shows only
 * when every file of this generation was downloaded, so keys from a newer
 * generation are never confirmed by an older download.
 */
const purposes: Record<string, string> = {
  "enrollment-key.pem":
    "Approves API keys and Members. Keep it on the machine you use for that.",
  "recovery-key.pem":
    "Replaces a lost enrollment key. Store it offline, away from the enrollment key.",
};

const connectingPurposes: Record<string, string> = {
  "enrollment-key.pem":
    "You use it in a few minutes, to prove that it is you. Keep it on this computer.",
  "recovery-key.pem":
    "It makes a new key file if you lose the first one. Keep it somewhere else, on a USB stick for example.",
};

/*
 * A checklist: one item per file to download, then the confirmation, which
 * opens once every file is downloaded. Each item ticks itself when done.
 */
export function SaveKeys({
  generationID,
  files,
  confirmation,
  saved,
  onSavedChange,
}: {
  generationID: number;
  files: KeyToSave[];
  confirmation: string;
  saved: boolean;
  onSavedChange: (saved: boolean) => void;
}) {
  const [downloaded, setDownloaded] = useState<string[]>([]);
  let purposesHere = purposes;
  if (useConnecting()) {
    purposesHere = connectingPurposes;
  }
  const done = (file: KeyToSave) =>
    downloaded.includes(`${generationID}/${file.fileName}`);
  const all = files.every(done);
  const confirmed = saved && all;

  function download(file: KeyToSave): void {
    downloadFile(file.fileName, file.pem);
    setDownloaded([...downloaded, `${generationID}/${file.fileName}`]);
  }

  return (
    <ol className="key-checklist">
      {files.map((file) => {
        let label = `Download ${file.fileName}`;
        let text = "Download";
        if (done(file)) {
          label = `Download ${file.fileName} again`;
          text = "Again";
        }
        return (
          <li key={file.fileName} data-done={done(file) || undefined}>
            <span className="key-check" aria-hidden="true" />
            <span className="key-check-text">
              <strong>Download {file.fileName}</strong>
              <span>{purposesHere[file.fileName]}</span>
            </span>
            <button
              type="button"
              className="secondary-button"
              aria-label={label}
              onClick={() => download(file)}
            >
              {text}
            </button>
          </li>
        );
      })}
      <li data-done={confirmed || undefined} data-locked={!all || undefined}>
        <label className="key-check-confirm">
          <input
            type="checkbox"
            aria-label={confirmation}
            checked={confirmed}
            disabled={!all}
            onChange={(event) => onSavedChange(event.target.checked)}
          />
          <span className="key-check" aria-hidden="true" />
          <span className="key-check-text">
            <strong>{confirmation}</strong>
            <span>Opens once every file is downloaded.</span>
          </span>
        </label>
      </li>
    </ol>
  );
}
