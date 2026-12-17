import type { LimitScope } from "@usewisp/embed-protocol/turn";
import type { AssistantLimits } from "./assistantDocument.js";
import type { Queryable } from "./database.js";
import type { LiveTurns } from "./runningTurns.js";
import { dropExpiredHolds, usageWindows } from "./usageLedger.js";
import type { UsageScope, UsageWindows } from "./usageLedger.js";

export interface LimitHit {
  scope: LimitScope;
  retryAt: string;
}

export type TurnLimits = Pick<AssistantLimits, "tokensPerEndUserPerDay" | "concurrentTurnsPerEndUser" | "tokensPerDay" | "tokensPerMonth" | "concurrentTurns">;

function capRetryAt(cap: number | undefined, used: number, windows: UsageWindows, proposedTokens: number, windowEnd: string): string | undefined {
  if (cap === undefined || used + proposedTokens <= cap) {
    return undefined;
  }
  if (used - windows.assistantHeld + proposedTokens <= cap) {
    return windows.concurrencyRetryAt;
  }
  return windowEnd;
}

export function capsAssistantTokens(limits: TurnLimits): boolean {
  return limits.tokensPerDay !== undefined || limits.tokensPerMonth !== undefined;
}

/*
 * Picks the limit that refuses a Turn, the Organization's first. The
 * Assistant's caps count the tokens the Turn would hold on top of what is
 * used and held, so a Turn that fits exactly is admitted. A Turn that
 * would fit once the running Turns release their holds retries as soon as a
 * concurrent Turn would; the other limits refuse once what is used and held
 * reaches them.
 */
export function limitHit(windows: UsageWindows, limits: TurnLimits, proposedTokens: number): LimitHit | undefined {
  if (windows.organizationUsed >= windows.organizationLimit) {
    return { scope: "organizationMonth", retryAt: windows.monthEnd };
  }
  const monthRetryAt = capRetryAt(limits.tokensPerMonth, windows.assistantMonthUsed, windows, proposedTokens, windows.monthEnd);
  if (monthRetryAt !== undefined) {
    return { scope: "assistantMonth", retryAt: monthRetryAt };
  }
  const dayRetryAt = capRetryAt(limits.tokensPerDay, windows.assistantDayUsed, windows, proposedTokens, windows.dayEnd);
  if (dayRetryAt !== undefined) {
    return { scope: "assistantDay", retryAt: dayRetryAt };
  }
  if (windows.usageGroupLimit !== null && windows.usageGroupUsed >= windows.usageGroupLimit) {
    return { scope: "usageGroupMonth", retryAt: windows.monthEnd };
  }
  if (windows.endUserUsed >= limits.tokensPerEndUserPerDay) {
    return { scope: "endUserDay", retryAt: windows.dayEnd };
  }
  if (windows.liveTurns.endUser >= limits.concurrentTurnsPerEndUser) {
    return { scope: "concurrentTurns", retryAt: windows.concurrencyRetryAt };
  }
  if (limits.concurrentTurns !== undefined && windows.liveTurns.assistant >= limits.concurrentTurns) {
    return { scope: "assistantConcurrentTurns", retryAt: windows.concurrencyRetryAt };
  }
  return undefined;
}

export async function lockAdmissions(db: Queryable, organizationID: string): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [organizationID]);
}

/*
 * Decides whether a Turn may start, inside the transaction that would admit
 * it. Admissions of one Organization wait for each other until that
 * transaction ends, so the hold each one adds is counted by the next. Once
 * the lock is held, the caller counts from memory the End User's Turns noted
 * earlier and the Turns admitted on the whole Assistant, so a Turn that waits
 * for the lock blocks no other End User. Holds left by Turns that never
 * settled are dropped once expired.
 */
export async function reachedLimit(db: Queryable, scope: UsageScope, limits: TurnLimits, admission: { liveTurns: () => LiveTurns; proposedTokens: number }): Promise<LimitHit | undefined> {
  await lockAdmissions(db, scope.organizationID);
  await dropExpiredHolds(db, scope.organizationID);
  return limitHit({ ...(await usageWindows(db, scope, capsAssistantTokens(limits))), liveTurns: admission.liveTurns() }, limits, admission.proposedTokens);
}
