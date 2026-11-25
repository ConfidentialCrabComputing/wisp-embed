import { useEffect } from "react";
import type { DictationState } from "@wisp-embed/sdk/dictation";
import { useDictation } from "@wisp-embed/react/useDictation";

const labels: Record<DictationState, string> = {
  idle: "Dictate a message",
  starting: "Opening the microphone",
  recording: "Stop and transcribe",
  transcribing: "Transcribing",
};

export function DictationButton({ onText }: { onText: (text: string) => void }) {
  const { status, text, start, stop } = useDictation();

  useEffect(() => {
    if (text) {
      onText(text);
    }
  }, [text, onText]);

  const toggle = () => {
    if (status === "recording") {
      stop();
      return;
    }
    if (status === "idle") {
      void start();
    }
  };

  return (
    <button
      type="button"
      className={`wisp-dictate wisp-dictate-${status}`}
      aria-label={labels[status]}
      title={labels[status]}
      disabled={status === "starting" || status === "transcribing"}
      onClick={toggle}
    >
      <span className="wisp-dictate-icon" />
    </button>
  );
}
