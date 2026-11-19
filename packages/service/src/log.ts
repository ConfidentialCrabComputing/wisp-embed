export type Outcome =
  | "completed"
  | "assistantNotFound"
  | "organizationNotFound"
  | "apiKeyNotFound"
  | "lastFullAccessKey"
  | "unauthenticated"
  | "forbidden"
  | "tokenExpired"
  | "originNotAllowed"
  | "preflightRefused"
  | "conversationNotFound"
  | "imageNotFound"
  | "turnInProgress"
  | "toolResultsRequired"
  | "toolResultsMismatch"
  | "toolCallsInvalid"
  | "turnExpired"
  | "conversationDeleted"
  | "turnTimedOut"
  | "answerTooLong"
  | "invalidRequest"
  | "payloadTooLarge"
  | "unsupportedMediaType"
  | "routeNotFound"
  | "internalError"
  | "storedDataIntegrity"
  | "proxyAuthFailed"
  | "proxyAuthRefused"
  | "proxyUnreachable"
  | "proxyRejected"
  | "proxyUnavailable"
  | "proxyQuota"
  | "proxyRateLimited"
  | "usageMissing"
  | "limit"
  | "modelMismatch"
  | "metadataInvalid"
  | "streamMalformed"
  | "streamBroken"
  | "streamIncomplete"
  | "stalled"
  | "contextTooLong";

export interface LogRecord {
  route: string;
  status: number;
  durationMs: number;
  outcome: Outcome;
}

export type LogSink = (record: LogRecord) => void;

export const stderrSink: LogSink = (record) => {
  process.stderr.write(`${JSON.stringify(record)}\n`);
};
