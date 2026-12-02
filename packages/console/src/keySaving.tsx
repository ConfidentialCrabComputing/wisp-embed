import { useRef, useState } from "react";
import { Field } from "./formField.js";
import { useCopy } from "./clipboard.js";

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
  const done = (file: KeyToSave) =>
    downloaded.includes(`${generationID}/${file.fileName}`);
  const all = files.every(done);

  function download(file: KeyToSave): void {
    downloadFile(file.fileName, file.pem);
    setDownloaded([...downloaded, `${generationID}/${file.fileName}`]);
  }

  return (
    <div className="key-save">
      <div className="actions">
        {files.map((file) => {
          let label = `Download ${file.fileName}`;
          if (done(file)) {
            label = `Download ${file.fileName} again`;
          }
          return (
            <button
              key={file.fileName}
              type="button"
              className="secondary-button"
              onClick={() => download(file)}
            >
              {label}
            </button>
          );
        })}
      </div>
      <Field label={confirmation} error={undefined}>
        <input
          type="checkbox"
          checked={saved && all}
          disabled={!all}
          onChange={(event) => onSavedChange(event.target.checked)}
        />
      </Field>
    </div>
  );
}

export function OneTimeSecret({
  intro,
  secret,
  onDone,
}: {
  intro: string;
  secret: string;
  onDone: () => void;
}) {
  const { label: copyLabel, copy } = useCopy(secret);
  return (
    <div className="message key-request" role="status">
      <p>{intro}</p>
      <code>{secret}</code>
      <div className="actions">
        <button className="secondary-button" onClick={() => void copy()}>
          {copyLabel}
        </button>
        <button className="quiet" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}
