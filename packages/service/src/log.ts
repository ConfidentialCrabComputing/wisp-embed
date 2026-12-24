import type { ChannelErrorCode } from "@usewisp/embed-protocol/channelConstants";
import type { DictationRefusal } from "@usewisp/embed-protocol/dictation";
import type { RealtimeRefusal } from "@usewisp/embed-protocol/realtimeDictation";

export type Outcome =
  | "assistantNotFound"
  | "assistantChanged"
  | "accessModeImmutable"
  | "noBackendAssistant"
  | "sessionTokenRequired"
  | "browserKeyRequired"
  | "publicAccessOff"
  | "sessionTokensBusy"
  | "installationNotFound"
  | "backOfficeKeyNotFound"
  | "backOfficeKeyInUse"
  | "tooManyBackOfficeKeys"
  | "promptVariablesDeclared"
  | "appearanceChanged"
  | "installationUnavailable"
  | "installationNeedsNoBackend"
  | "siteNotAllowed"
  | "panelOriginsUsedUp"
  | "copilotUnavailable"
  | "organizationNotFound"
  | "clerkOrganizationAlreadyLinked"
  | "operatorOrganization"
  | "apiKeyNotFound"
  | "lastFullAccessKey"
  | "tooManyPendingKeys"
  | "pendingKeyChanged"
  | "recoveryKeyLocked"
  | "organizationPendingApproval"
  | "memberPendingApproval"
  | "tooManyOrganizationRequests"
  | "organizationAlreadyApproved"
  | "selfServiceOff"
  | "selfServiceBusy"
  | "limitSetByWisp"
  | "passkeyNeeded"
  | "tooManySelfServiceOrganizations"
  | "keysAlreadyHeld"
  | "houseStyleChanged"
  | "enrollmentKeyInUse"
  | "clerkOrganizationNotLinked"
  | "memberNotFound"
  | "passkeysDisabled"
  | "passkeyInvalid"
  | "tooManyPasskeys"
  | "passkeyInUse"
  | "passkeyNotFound"
  | "requestReplayed"
  | "enrollmentReplayed"
  | "unauthenticated"
  | "memberAuthUnavailable"
  | "memberAuthDisabled"
  | "forbidden"
  | "tokenExpired"
  | "originNotAllowed"
  | "conversationNotFound"
  | "imageNotFound"
  | "turnInProgress"
  | "turnExceedsAssistantBudget"
  | "attachmentExceedsAssistantBudget"
  | "turnCancelled"
  | "documentNotFound"
  | "documentsNotAccepted"
  | "documentProcessing"
  | "documentReaderBusy"
  | "assistantDocumentReaderBusy"
  | "tooManyUnsentDocuments"
  | "unsupportedDocument"
  | "legacyOffice"
  | "protectedOffice"
  | "toolResultsRequired"
  | "toolResultsMismatch"
  | "toolCallsInvalid"
  | "tooManyToolCalls"
  | "outputTokenLimit"
  | "finishInvalid"
  | "turnTimedOut"
  | "answerTooLong"
  | "invalidRequest"
  | "payloadTooLarge"
  | "unsupportedMediaType"
  | "routeNotFound"
  | "internalError"
  | "settlementFailed"
  | "usageLost"
  | "storedDataIntegrity"
  | "proxyUnreachable"
  | "proxyRejected"
  | "proxyUnavailable"
  | "proxyQuota"
  | "proxyRateLimited"
  | "usageMissing"
  | "modelMismatch"
  | "metadataInvalid"
  | "streamMalformed"
  | "streamBroken"
  | "streamIncomplete"
  | "stalled"
  | "contextTooLong"
  | "proxyUnattested"
  | "unsupportedFormat"
  | "fileTooLarge"
  | "knowledgeBaseFull"
  | "knowledgeFileNotFound"
  | "knowledgeIndexFailed"
  | DictationRefusal
  | RealtimeRefusal
  | ProxyCheckOutcome;

export type ProxyCheckOutcome =
  | "proxyAttested"
  | "pinsUnavailable"
  | "pinsInvalid"
  | "pinsStale"
  | "pinsRollback"
  | "attestationUnreachable"
  | "proxyNoTEE"
  | "collateralUnavailable"
  | "verifierUnavailable"
  | "attestationRefused"
  | "attestationTimedOut"
  | "attestationCheckFailed"
  | "pinsRevoked";

export interface LogRecord {
  route: string;
  status: number;
  durationMs: number;
  outcome: Outcome;
}

export type LogSink = (record: LogRecord) => void;

export type ChannelRoute = "handshake" | "tunnel";

export interface ChannelLogRecord {
  route: ChannelRoute;
  status: number;
  durationMs: number;
  channelError?: ChannelErrorCode;
}

export type ChannelLogSink = (record: ChannelLogRecord) => void;

export type OperatorAction = "listOrganizations" | "createOrganization" | "setMonthlyTokenLimit" | "approveOrganization" | "rejectOrganization" | "readUsage";

export interface OperatorLogRecord {
  route: "operator";
  action: OperatorAction;
  actor: string;
  status: number;
}

export type OperatorLogSink = (record: OperatorLogRecord) => void;

export interface DocumentReadLogRecord {
  route: "documentRead";
  reader: "child" | "service";
  waitMs: number;
  durationMs: number;
}

export type DocumentReadLogSink = (record: DocumentReadLogRecord) => void;

export interface LedgerCorrectionLogRecord {
  route: "ledgerCorrection";
  waiting: number;
}

export type ServiceLogRecord = LogRecord | ChannelLogRecord | OperatorLogRecord | DocumentReadLogRecord | LedgerCorrectionLogRecord;

export type ServiceLogSink = (record: ServiceLogRecord) => void;

export const stderrSink: ServiceLogSink = (record) => {
  process.stderr.write(`${JSON.stringify(record)}\n`);
};
