import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { DictationResult, DictationState } from "@usewisp/embed-sdk/dictation";
import { idleDictation } from "./dictationBinding.js";
import { useController } from "./conversationContext.js";

export interface UseDictationValue {
  status: DictationState;
  inputLevel: number;
  text: string;
  result?: DictationResult;
  start: () => Promise<DictationResult | undefined>;
  stop: () => void;
  cancel: () => void;
  getInputVolume: () => number;
}

export function useDictation(): UseDictationValue {
  const { dictation } = useController();
  const [owner] = useState(() => ({}));
  const snapshot = useSyncExternalStore(dictation.subscribe, dictation.getSnapshot, () => idleDictation);
  useEffect(() => () => dictation.release(owner), [dictation, owner]);
  const start = useCallback(() => dictation.start(owner), [dictation, owner]);
  const getInputVolume = useCallback(() => dictation.getSnapshot().level, [dictation]);
  let text = "";
  if (snapshot.result?.kind === "text") {
    text = snapshot.result.text;
  }
  return {
    status: snapshot.state,
    inputLevel: snapshot.level,
    text,
    result: snapshot.result,
    start,
    stop: dictation.stop,
    cancel: dictation.cancel,
    getInputVolume,
  };
}
