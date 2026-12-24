import type { LimitScope } from "@usewisp/embed-protocol/turn";
import { RequestFailed } from "@usewisp/embed-sdk/transport";
import type { ConversationSnapshot } from "@usewisp/embed-react/conversationTypes";
import type { PanelLocale, PanelTexts } from "./panelTexts.js";

export interface PanelNotice {
  text: string;
  action?: "reload" | "help" | "check";
  blocksSending: boolean;
}

const shared: ReadonlySet<LimitScope> = new Set(["assistantDay", "assistantMonth", "assistantConcurrentTurns", "organizationMonth", "usageGroupMonth"]);
const closedCodes = new Set(["installationUnavailable", "publicAccessOff", "organizationPendingApproval", "originNotAllowed", "assistantNotFound"]);
const busyCodes = new Set(["sessionTokensBusy", "busy", "modelUnavailable"]);

export function failureCodeOf(error: unknown): string {
  if (error instanceof RequestFailed) {
    return error.code ?? error.reason;
  }
  return "unknown";
}

export function isWaiting(retryAt: string | undefined): boolean {
  return Date.parse(retryAt ?? "") > Date.now();
}

function limitText(scope: LimitScope | undefined, texts: PanelTexts): string {
  if (scope === "concurrentTurns") {
    return texts.limitRunning;
  }
  if (scope && !shared.has(scope)) {
    return texts.limitVisitor;
  }
  return texts.limitShared;
}

function withTime(text: string, retryAt: string | undefined, locale: PanelLocale, texts: PanelTexts): string {
  if (!isWaiting(retryAt)) {
    return text;
  }
  const at = new Date(retryAt ?? "");
  const format: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
  if (at.getTime() - Date.now() > 12 * 3_600_000) {
    format.day = "numeric";
    format.month = "long";
  }
  return `${text} ${texts.retryAt.replace("{time}", at.toLocaleString(locale, format))}`;
}

export function noticeOfCode(code: string, texts: PanelTexts): PanelNotice {
  if (closedCodes.has(code)) {
    return { text: texts.suspended, action: "check", blocksSending: true };
  }
  if (code === "turnExceedsAssistantBudget") {
    return { text: texts.budget, action: "help", blocksSending: false };
  }
  if (busyCodes.has(code)) {
    return { text: texts.busy, blocksSending: false };
  }
  return { text: texts.sendFailed, blocksSending: false };
}

export function statusNotice(snapshot: Pick<ConversationSnapshot, "status" | "limitScope" | "retryAt">, locale: PanelLocale, texts: PanelTexts): PanelNotice | undefined {
  if (snapshot.status === "attestation_failed") {
    return { text: texts.attestation, action: "reload", blocksSending: true };
  }
  if (snapshot.status === "limit" && isWaiting(snapshot.retryAt)) {
    return { text: withTime(limitText(snapshot.limitScope, texts), snapshot.retryAt, locale, texts), action: "help", blocksSending: true };
  }
  if (snapshot.status === "unavailable") {
    return { text: withTime(texts.busy, snapshot.retryAt, locale, texts), blocksSending: isWaiting(snapshot.retryAt) };
  }
  return undefined;
}
