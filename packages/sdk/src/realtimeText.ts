export interface PartialText {
  eventID: number;
  text: string;
}

/*
 * Writes a partial event into the dictation's text: its text replaces
 * everything from its offset, in UTF-16 code units, to the end. An event
 * whose ID is not above the last one applied changes nothing, so a resent
 * or replayed event never rewrites newer text.
 */
export function applyPartial(current: PartialText, event: { eventID: number; offset: number; text: string }): PartialText {
  if (event.eventID <= current.eventID) {
    return current;
  }
  return { eventID: event.eventID, text: current.text.slice(0, event.offset) + event.text };
}
