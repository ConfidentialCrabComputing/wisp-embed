import type { Assistant, Draft, FieldErrors } from "./assistantForm.js";
import { CountField, QuantityField } from "./numberFields.js";
import { sizeUnits, speechUnits } from "./quantity.js";
import type { Unit } from "./quantity.js";
import { realtimeText } from "./realtimeText.js";
import { SwitchRow } from "./switchRow.js";

const minutes: Unit = { label: "minutes", size: 60 };
const megabytes: Unit = { label: "MB", size: 1_024 ** 2 };

export const voiceAndFilesFields = ["dictation", "realtimeDictation", "dictationSecondsPerDay", "attachmentBytesPerDay", "imagesPerMessage", "imageBytes", "documentsPerMessage", "documentBytes", "concurrentDocumentReads"] as const;

/** Whether speech and files work now. Without a sign-in, each stays off until its limit of the day is set. */
export function voiceAndFilesState(draft: Draft) {
  const isPublic = draft.access === "noBackend";
  const isVoiceLocked = isPublic && draft.dictationSecondsPerDay.trim() === "";
  const areFilesLocked = isPublic && draft.attachmentBytesPerDay.trim() === "";
  return {
    isVoiceLocked,
    areFilesLocked,
    hasVoice: draft.dictation && !isVoiceLocked,
    hasFiles: !areFilesLocked && (Number(draft.imagesPerMessage) > 0 || Number(draft.documentsPerMessage) > 0),
  };
}

export function voiceAndFilesSummary(draft: Draft): string {
  const { hasVoice, hasFiles } = voiceAndFilesState(draft);
  if (hasVoice && hasFiles) {
    return "Voice and files";
  }
  if (hasVoice) {
    return "Voice only";
  }
  if (hasFiles) {
    return "Files only";
  }
  return "Off";
}

export function VoiceAndFilesFields({ assistant, draft, errors, isBusy, everyone, onChange }: { assistant: Assistant | undefined; draft: Draft; errors: FieldErrors; isBusy: boolean; everyone: string; onChange: (draft: Draft) => void }) {
  const isPublic = draft.access === "noBackend";
  const { isVoiceLocked, areFilesLocked, hasVoice } = voiceAndFilesState(draft);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => onChange({ ...draft, [key]: value });
  let emptyLimit = "No limit";
  let speechHint = "Leave it empty for no limit.";
  let filesHint = "Leave it empty for no limit.";
  let readsHint = "Leave it empty for no limit. 5 at most.";
  if (isPublic) {
    emptyLimit = "Off";
    speechHint = "Set a time to allow speech.";
    filesHint = "Set a size to allow files.";
    readsHint = "Needed to accept documents. 5 at most.";
  }
  let voiceText = "What they say becomes text.";
  if (isVoiceLocked) {
    voiceText = "First set how much speech you allow per day.";
  }
  let imagesPerMessage = draft.imagesPerMessage;
  let documentsPerMessage = draft.documentsPerMessage;
  let countHint = "0 turns it off.";
  if (areFilesLocked) {
    imagesPerMessage = "0";
    documentsPerMessage = "0";
    countHint = "First set the files per day.";
  }
  return (
    <>
      <div className="field-pair">
        <QuantityField label={`Speech per day, ${everyone}`} hint={speechHint} units={speechUnits} emptyUnit={minutes} value={draft.dictationSecondsPerDay} error={errors.dictationSecondsPerDay} placeholder={emptyLimit} disabled={isBusy} onChange={(value) => set("dictationSecondsPerDay", value)} />
      </div>
      <SwitchRow
        title="Let people speak instead of typing"
        text={voiceText}
        checked={hasVoice}
        disabled={isVoiceLocked}
        error={errors.dictation}
        onChange={(checked) => onChange({ ...draft, dictation: checked, realtimeDictation: checked && assistant?.document.realtimeDictation === true })}
      />
      {hasVoice && <SwitchRow title="Show the words while they speak" text={realtimeText} checked={draft.realtimeDictation} error={errors.realtimeDictation} onChange={(checked) => set("realtimeDictation", checked)} />}
      <div className="field-pair">
        <QuantityField label={`Files per day, ${everyone}`} hint={filesHint} units={sizeUnits} emptyUnit={megabytes} value={draft.attachmentBytesPerDay} error={errors.attachmentBytesPerDay} placeholder={emptyLimit} disabled={isBusy} onChange={(value) => set("attachmentBytesPerDay", value)} />
        <CountField label="Documents read at the same time" hint={readsHint} value={draft.concurrentDocumentReads} error={errors.concurrentDocumentReads} placeholder={emptyLimit} onChange={(value) => set("concurrentDocumentReads", value)} />
        <CountField label="Images per message" hint={countHint} value={imagesPerMessage} error={errors.imagesPerMessage} disabled={areFilesLocked} onChange={(value) => set("imagesPerMessage", value)} />
        <QuantityField label="Largest image" units={sizeUnits} emptyUnit={megabytes} value={draft.imageBytes} error={errors.imageBytes} disabled={isBusy} onChange={(value) => set("imageBytes", value)} />
        <CountField label="Documents per message" hint={countHint} value={documentsPerMessage} error={errors.documentsPerMessage} disabled={areFilesLocked} onChange={(value) => set("documentsPerMessage", value)} />
        <QuantityField label="Largest document" units={sizeUnits} emptyUnit={megabytes} value={draft.documentBytes} error={errors.documentBytes} disabled={isBusy} onChange={(value) => set("documentBytes", value)} />
      </div>
    </>
  );
}
