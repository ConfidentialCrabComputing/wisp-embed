import { Fragment } from "react";
import { useCopy } from "./clipboard.js";

export function CopyID({ value }: { value: string }) {
  const { label, copy } = useCopy(value);
  return (
    <span className="copy-id">
      <code>
        {value.split(" ").map((word, index) => (
          <Fragment key={index}>
            {index > 0 && " "}
            <span className="copy-word">{word}</span>
          </Fragment>
        ))}
      </code>
      <button
        type="button"
        className="quiet"
        aria-label={`Copy ${value}`}
        onClick={() => void copy()}
      >
        {label}
      </button>
    </span>
  );
}
