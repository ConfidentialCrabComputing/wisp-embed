import { useEffect } from "react";
import type { DictationState } from "@usewisp/embed-sdk/dictation";
import { useDictation } from "@usewisp/embed-react/useDictation";

const labels: Record<DictationState, string> = {
  idle: "Dictate a message",
  starting: "Opening the microphone",
  recording: "Stop and transcribe",
  transcribing: "Transcribing",
};

/* `ready` is false until the capabilities arrive: the button is in place from the start, and works once dictation is known to be on. */
export function DictationButton({ ready, onText }: { ready: boolean; onText: (text: string) => void }) {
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
      disabled={!ready || status === "starting" || status === "transcribing"}
      onClick={toggle}
    >
      {status === "transcribing" && <span className="wisp-dictate-spinner" aria-hidden="true" />}
      {status !== "transcribing" && (
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3ZM19 10v2a7 7 0 0 1-14 0v-2M12 19v3" />
        </svg>
      )}
    </button>
  );
}
