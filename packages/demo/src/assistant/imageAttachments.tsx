import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import type { Capabilities } from "@usewisp/embed-protocol/capabilities";
import { InvalidMessage } from "@usewisp/embed-sdk/messageImages";
import type { InvalidMessageReason } from "@usewisp/embed-sdk/messageImages";

const reasonLabels: Record<InvalidMessageReason, string> = {
  textTooLong: "This message is too long.",
  imagesNotReadable: "This assistant can't read images.",
  tooManyImages: "Too many images for one message.",
  imageTypeNotAllowed: "Use a PNG, JPEG, GIF or WebP image.",
  imageTooLarge: "This image is too large.",
  imageTypeMismatch: "This file isn't the image type it claims to be.",
  imageTruncated: "This image is incomplete.",
  imageMalformed: "This image can't be read.",
};

export function messageProblem(error: unknown): string {
  if (error instanceof InvalidMessage) {
    return reasonLabels[error.reason];
  }
  return "The message couldn't be sent.";
}

function megabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function AttachButton({
  limits,
  files,
  onChange,
}: {
  limits: Capabilities["images"];
  files: File[];
  onChange: (files: File[], problem?: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const full = files.length >= limits.maxImagesPerMessage;

  const picked = (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = Array.from(event.target.files ?? []);
    event.target.value = "";
    const tooLarge = chosen.find((file) => file.size > limits.maxImageBytes);
    if (tooLarge) {
      onChange(
        files,
        `${tooLarge.name} is larger than ${megabytes(limits.maxImageBytes)}.`,
      );
      return;
    }
    const kept = [...files, ...chosen].slice(0, limits.maxImagesPerMessage);
    if (kept.length < files.length + chosen.length) {
      onChange(
        kept,
        `At most ${limits.maxImagesPerMessage} images per message.`,
      );
      return;
    }
    onChange(kept);
  };

  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        multiple
        accept={limits.mediaTypes.join(",")}
        onChange={picked}
      />
      <button
        type="button"
        className="wisp-attach"
        aria-label="Attach an image"
        title="Attach an image"
        disabled={full}
        onClick={() => input.current?.click()}
      >
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 12h14M12 5v14" />
        </svg>
      </button>
    </>
  );
}

function Preview({ file, onRemove }: { file: File; onRemove: () => void }) {
  const [url, setURL] = useState<string>();
  useEffect(() => {
    const created = URL.createObjectURL(file);
    setURL(created);
    return () => URL.revokeObjectURL(created);
  }, [file]);
  return (
    <span className="wisp-attachment">
      {url && <img src={url} alt={file.name} />}
      <button
        type="button"
        aria-label={`Remove ${file.name}`}
        onClick={onRemove}
      >
        ×
      </button>
    </span>
  );
}

export function PendingImages({
  files,
  onChange,
}: {
  files: File[];
  onChange: (files: File[]) => void;
}) {
  if (files.length === 0) {
    return null;
  }
  return (
    <div className="wisp-attachments">
      {files.map((file, index) => (
        <Preview
          key={`${file.name}-${file.lastModified}-${index}`}
          file={file}
          onRemove={() =>
            onChange(files.filter((_, position) => position !== index))
          }
        />
      ))}
    </div>
  );
}
