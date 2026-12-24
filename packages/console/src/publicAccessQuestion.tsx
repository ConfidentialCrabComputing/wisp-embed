import type { Assistant } from "./assistantForm.js";
import { ConfirmModal } from "./confirmModal.js";

/*
 * Asks about the version shown when the Member opened the question, so a
 * refresh behind the open question changes neither the question nor what
 * the confirmation sends.
 */
export function PublicAccessQuestion({ reviewed, onConfirm, onClose }: { reviewed: Assistant; onConfirm: (turnOn: boolean) => Promise<void>; onClose: () => void }) {
  const { name } = reviewed.document;
  const turnOn = reviewed.document.publicAccess !== true;
  let action = "Pause it";
  let title = `Pause ${name} everywhere?`;
  let text = "Visitors get no new answer on any site, also those who have it open. An answer being written can still finish. Conversations stay until their time is over.";
  if (turnOn) {
    action = "Turn it on";
    title = `Let ${name} answer visitors?`;
    text = "Anyone on its sites can then use it, within its spending limits.";
  }
  return <ConfirmModal title={title} text={text} actionLabel={action} isHarmless={turnOn} failure="Nothing changed, or the service did not confirm it. Read the message at the foot of the page, then try again." onConfirm={() => onConfirm(turnOn)} onClose={onClose} />;
}
