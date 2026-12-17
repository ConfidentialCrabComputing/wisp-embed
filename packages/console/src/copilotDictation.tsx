import { useEffect, useRef } from "react";
import type { DictationResult, DictationState } from "@usewisp/embed-sdk/dictation";
import { maxMessageBytes } from "@usewisp/embed-protocol/turn";
import { useDictation } from "@usewisp/embed-react/useDictation";
import microphoneIcon from "./icons/microphone.svg";

const labels: Record<DictationState, string> = {
  idle: "Dictate a message",
  starting: "Opening the microphone",
  recording: "Stop the dictation",
  transcribing: "Transcribing",
};

const encoder = new TextEncoder();

function prefixOf(base: string): string {
  if (base === "" || /\s$/.test(base)) {
    return base;
  }
  return `${base} `;
}

export function withDictated(base: string, dictated: string): string {
  if (!dictated) {
    return base;
  }
  return prefixOf(base) + dictated;
}

/*
 * Starts a realtime dictation in the browser language of the Member. The
 * room is the space that the draft leaves in one message. The SDK records a
 * clip instead when the Assistant does not take that language in realtime.
 */
export function CopilotDictationButton({ draft, onStart, onText, onRefused }: { draft: string; onStart: () => void; onText: (text: string) => void; onRefused: () => void }) {
  const { status, result, partialText, start, stop } = useDictation();
  const applied = useRef<DictationResult | undefined>(result);

  useEffect(() => {
    if (partialText !== undefined) {
      onText(partialText);
    }
  }, [partialText, onText]);

  useEffect(() => {
    if (!result || result === applied.current) {
      return;
    }
    applied.current = result;
    if (result.kind === "text") {
      onText(result.text);
      return;
    }
    onRefused();
  }, [result, onText, onRefused]);

  function toggle(): void {
    if (status === "recording") {
      stop();
      return;
    }
    if (status === "idle") {
      onStart();
      const roomBytes = maxMessageBytes - encoder.encode(prefixOf(draft)).byteLength;
      void start({ language: navigator.language, roomBytes });
    }
  }

  return (
    <button
      type="button"
      className="copilot-dictate"
      data-status={status}
      aria-label={labels[status]}
      title={labels[status]}
      disabled={status === "starting" || status === "transcribing"}
      onClick={toggle}
    >
      <img src={microphoneIcon} alt="" />
    </button>
  );
}
