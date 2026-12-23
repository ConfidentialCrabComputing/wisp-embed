import type { LimitScope } from "@usewisp/embed-protocol/turn";

const reasons: Record<LimitScope, string> = {
  assistantDay: "This site's assistant used its shared budget for today.",
  assistantMonth: "This site's assistant used its shared budget for this month.",
  assistantConcurrentTurns: "This site's assistant answers too many visitors at once.",
  organizationMonth: "This site used its budget for this month.",
  usageGroupMonth: "This group used its budget for this month.",
  endUserDay: "This wallet's browser used its budget for today.",
  concurrentTurns: "Too many answers run at once in this browser.",
};

function reasonOf(scope: LimitScope | undefined): string {
  if (!scope) {
    return "This assistant cannot answer for now.";
  }
  return reasons[scope];
}

const retryFormat: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" };

export function limitNotice(scope: LimitScope | undefined, retryAt: string | undefined): string {
  const reason = reasonOf(scope);
  const at = Date.parse(retryAt ?? "");
  if (Number.isNaN(at)) {
    return reason;
  }
  return `${reason} You can ask again at ${new Date(at).toLocaleString("en", retryFormat)}.`;
}

export function isWaiting(retryAt: string | undefined, now: number): boolean {
  return Date.parse(retryAt ?? "") > now;
}
