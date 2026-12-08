import type { StoredEntry } from "./conversations.js";
import { maxDocumentRequestBytes } from "./documentAssembly.js";
import { describedDocuments } from "./documentStore.js";
import { answeredTurns, isReplayedMessage } from "./requestAssembly.js";

const loadedMessages = 5;

function characters(entry: StoredEntry): number {
  return describedDocuments(entry).reduce((total, document) => total + document.characters, 0);
}

/*
 * The End User messages whose documents a Turn loads: of the latest five
 * replayed messages from the history start that carry documents, newest
 * first, whole messages as long as their characters add up to at most the
 * 2 MB a request carries, so that the rows a Turn reads stay bounded whatever
 * the documents hold. The latest End User message, the one the current Turn
 * answers, always keeps its documents, also during its tool rounds. Only the
 * stored descriptions are read to decide.
 */
export function loadedDocumentMessages(entries: StoredEntry[], currentTurnID: string, historyStart: number): StoredEntry[] {
  const answered = answeredTurns(entries);
  const replayed = entries.filter((entry) => entry.sequence >= historyStart && isReplayedMessage(entry, answered, currentTurnID));
  const latest = replayed.at(-1);
  const loaded: StoredEntry[] = [];
  let total = 0;
  for (const entry of replayed.filter((candidate) => describedDocuments(candidate).length > 0).slice(-loadedMessages).reverse()) {
    total += characters(entry);
    if (entry !== latest && total > maxDocumentRequestBytes) {
      return loaded;
    }
    loaded.push(entry);
  }
  return loaded;
}
