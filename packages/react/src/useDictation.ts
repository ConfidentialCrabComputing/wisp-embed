import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { DictationResult, DictationStart, DictationState } from "@usewisp/embed-sdk/dictation";
import { idleDictation } from "./dictationBinding.js";
import { useController } from "./conversationContext.js";

export interface UseDictationValue {
  status: DictationState;
  inputLevel: number;
  text: string;
  partialText?: string;
  capturing: boolean;
  confirmed: boolean;
  result?: DictationResult;
  start: (() => Promise<DictationResult | undefined>) & ((options?: DictationStart) => Promise<DictationResult | undefined>);
  stop: () => void;
  cancel: () => void;
  getInputVolume: () => number;
}

export function useDictation(): UseDictationValue {
  const { dictation } = useController();
  const [owner] = useState(() => ({}));
  const snapshot = useSyncExternalStore(dictation.subscribe, dictation.getSnapshot, () => idleDictation);
  useEffect(() => () => dictation.release(owner), [dictation, owner]);
  const start = useCallback((options?: DictationStart) => dictation.start(owner, options), [dictation, owner]);
  const getInputVolume = useCallback(() => dictation.getSnapshot().level, [dictation]);
  let text = "";
  let confirmed = true;
  if (snapshot.result?.kind === "text") {
    text = snapshot.result.text;
    confirmed = snapshot.result.confirmed;
  }
  return {
    status: snapshot.state,
    inputLevel: snapshot.level,
    text,
    partialText: snapshot.partialText,
    capturing: snapshot.state === "recording",
    confirmed,
    result: snapshot.result,
    start,
    stop: dictation.stop,
    cancel: dictation.cancel,
    getInputVolume,
  };
}
