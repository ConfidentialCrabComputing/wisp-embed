import type { FailedTurnOutcome } from "@usewisp/embed-sdk/turnStream";

const tryAgainSoon = "The assistant is unavailable right now. Try again in a moment.";
const connectionFailed = "The connection to the assistant failed. Try again in a moment.";
const stopped = "The answer was stopped.";
const notSetUp = "The assistant is not set up correctly. Try again later.";
const readerBusy = "The assistant is reading other documents. Try again in a moment.";
const busy = "The assistant is busy. Try again in a moment.";
const typeNotAccepted = "This file type is not accepted.";
const finishingStep = "The assistant is still finishing a step. Try again in a moment.";

const reasonSentences: Record<FailedTurnOutcome["reason"], string> = {
  modelUnavailable: tryAgainSoon,
  modelMismatch: tryAgainSoon,
  modelFailed: "The answer stopped before its end. Try again.",
  turnExpired: "The answer took too long. Try again with a shorter request.",
  contextTooLong: "This message is too long for the assistant. Send a shorter one, or start a new conversation.",
  knowledgeBaseUnavailable: "The assistant could not read its documents. Try again in a moment.",
  cancelled: stopped,
  conversationDeleted: "This conversation was deleted. Start a new one.",
  refused: "This message was not accepted.",
  unauthenticated: "The assistant could not confirm who you are. Reload the page to try again.",
  requestRejected: connectionFailed,
  responseLost: connectionFailed,
  streamBroken: connectionFailed,
  channelFailed: connectionFailed,
  busy,
  tooLarge: "This message is too large to send. Send a shorter one, or fewer attachments.",
  attestationFailed: "The assistant could not verify its server. Reload the page to try again.",
  protocolError: "The assistant sent an answer that this page cannot read. Reload the page to try again.",
  aborted: stopped,
  interrupted: "The answer was lost. Send your message again.",
};

const refusalSentences: Record<string, string> = {
  originNotAllowed: notSetUp,
  organizationPendingApproval: "The assistant is not available yet.",
  organizationNotLinked: notSetUp,
  organizationUnavailable: tryAgainSoon,
  browserKeyRequired: notSetUp,
  tokenExpired: "Your access to the assistant expired. Reload the page to try again.",
  forbidden: "You cannot do this here.",
  publicAccessOff: "The assistant is turned off for now. Try again later.",
  assistantNotFound: "The assistant is not available.",
  conversationNotFound: "This conversation no longer exists. Start a new one.",
  turnInProgress: "An answer is already running in this conversation. Wait for it to end, then send again.",
  turnExceedsAssistantBudget: "This request is too large for the assistant. Send a shorter message.",
  attachmentBudgetExhausted: "No more attachments can be sent today. Send your message without them.",
  attachmentExceedsAssistantBudget: "This attachment is too large. Attach a smaller one.",
  assistantDocumentReaderBusy: readerBusy,
  documentReaderBusy: readerBusy,
  dictationBudgetExhausted: "Dictation is used up for today. Type your message instead.",
  dictationExceedsAssistantBudget: "This recording is too long. Record a shorter one, or type.",
  sessionTokenRequired: notSetUp,
  noBackendAssistant: notSetUp,
  sessionTokensBusy: busy,
  accessModeImmutable: notSetUp,
  assistantChanged: "The assistant changed meanwhile. Try again.",
  toolResultsRequired: finishingStep,
  toolResultsMismatch: finishingStep,
  invalidRequest: "This request was not accepted. Check it and try again.",
  storedDataIntegrity: "This conversation could not be read. Start a new one.",
  payloadTooLarge: "This file is too large. Attach a smaller one.",
  unsupportedDocument: typeNotAccepted,
  legacyOffice: "This Office format is too old. Save the file in a newer format and attach it again.",
  protectedOffice: "This file has a password. Remove it and attach the file again.",
  documentsNotAccepted: "This assistant does not accept files.",
  tooManyUnsentDocuments: "Too many files wait to be sent. Send or remove one first.",
  documentProcessing: "This file is still being read. Try again in a moment.",
  documentNotFound: "This file is no longer available.",
  imageNotFound: "This image is no longer available.",
  unsupportedMediaType: typeNotAccepted,
  signedOut: "You are signed out. Sign in again to use the assistant.",
  endUserChanged: "Someone else is signed in now. The assistant stopped.",
};

export const fallbackFailureSentence = "The assistant could not do this. Try again.";

export const defaultFailureSentences: Readonly<Record<string, string>> = Object.freeze({ ...reasonSentences, ...refusalSentences });

/*
 * The English sentence for a failure code: a Turn's reason, such as the
 * failure of an assistant message, or a refusal code, such as the message of
 * the error status. A sentence of overrides wins over the default one; a
 * code that neither holds, or no code, gives the fallback sentence. Only own
 * keys count, so a code such as "toString" is unknown.
 */
export function failureSentence(code: string | undefined, overrides: Readonly<Record<string, string>> = {}): string {
  if (code === undefined) {
    return fallbackFailureSentence;
  }
  if (Object.hasOwn(overrides, code)) {
    return overrides[code] ?? fallbackFailureSentence;
  }
  if (Object.hasOwn(defaultFailureSentences, code)) {
    return defaultFailureSentences[code] ?? fallbackFailureSentence;
  }
  return fallbackFailureSentence;
}
