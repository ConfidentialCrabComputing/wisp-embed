import type { Draft, FieldErrors } from "./assistantForm.js";
import { actsOnPage, withoutPageActions } from "./pageActions.js";

export type DraftView = "instructions" | "settings";

const instructionFields = new Set(["name", "model", "template", "form"]);

const labels: Record<keyof Draft, string> = {
  name: "Name",
  model: "Model",
  template: "Instructions",
  clientTools: "Client Tools",
  tokensPerEndUserPerDay: "Spending limits",
  tokensPerDay: "Spending limits",
  tokensPerMonth: "Spending limits",
  concurrentTurnsPerEndUser: "Answers at the same time",
  concurrentTurns: "Answers at the same time",
  imageBytes: "Files",
  imagesPerMessage: "Files",
  documentBytes: "Files",
  documentsPerMessage: "Files",
  attachmentBytesPerDay: "Files",
  concurrentDocumentReads: "Files",
  dictationSecondsPerDay: "Voice",
  dictation: "Voice",
  realtimeDictation: "Voice",
  retentionMinutes: "How long conversations are kept",
  allowedOrigins: "Allowed addresses",
  cancelOnDisconnect: "Lost connections",
  access: "Who it is for",
};

export function viewOfField(field: string): DraftView {
  if (instructionFields.has(field)) {
    return "instructions";
  }
  return "settings";
}

export interface DraftChange {
  view: DraftView;
  label: string;
}

/** What a save would change, in the words of the page. The switch of the page actions counts as one change, not as new instructions and tools. */
export function draftChanges(draft: Draft, saved: Draft): DraftChange[] {
  const changes: DraftChange[] = [];
  let [after, before] = [draft, saved];
  if (actsOnPage(draft) !== actsOnPage(saved)) {
    changes.push({ view: "settings", label: "Actions on the page" });
    [after, before] = [withoutPageActions(draft), withoutPageActions(saved)];
  }
  for (const field of Object.keys(labels) as (keyof Draft)[]) {
    const label = labels[field];
    if (JSON.stringify(after[field]) !== JSON.stringify(before[field]) && !changes.some((change) => change.label === label)) {
      changes.push({ view: viewOfField(field), label });
    }
  }
  return changes;
}

export function viewsWithErrors(errors: FieldErrors): DraftView[] {
  const views = new Set(Object.keys(errors).map(viewOfField));
  return (["instructions", "settings"] as const).filter((view) => views.has(view));
}
