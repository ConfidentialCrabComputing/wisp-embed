import type { LimitScope } from "@usewisp/embed-protocol/turn";
import type { AssistantLimits } from "./assistantDocument.js";
import type { Queryable } from "./database.js";
import { dropExpiredHolds, usageWindows } from "./usageLedger.js";
import type { UsageScope, UsageWindows } from "./usageLedger.js";

export interface LimitHit {
  scope: LimitScope;
  retryAt: string;
}

export type TurnLimits = Pick<AssistantLimits, "tokensPerEndUserPerDay" | "concurrentTurnsPerEndUser">;

export function limitHit(windows: UsageWindows, limits: TurnLimits): LimitHit | undefined {
  if (windows.organizationUsed >= windows.organizationLimit) {
    return { scope: "organizationMonth", retryAt: windows.monthEnd };
  }
  if (windows.usageGroupLimit !== null && windows.usageGroupUsed >= windows.usageGroupLimit) {
    return { scope: "usageGroupMonth", retryAt: windows.monthEnd };
  }
  if (windows.endUserUsed >= limits.tokensPerEndUserPerDay) {
    return { scope: "endUserDay", retryAt: windows.dayEnd };
  }
  if (windows.liveTurns >= limits.concurrentTurnsPerEndUser) {
    return { scope: "concurrentTurns", retryAt: windows.concurrencyRetryAt };
  }
  return undefined;
}

export async function lockAdmissions(db: Queryable, organizationID: string): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [organizationID]);
}

/*
 * Decides whether a Turn may start, inside the transaction that would admit
 * it. Admissions of one Organization wait for each other until that
 * transaction ends, so the hold each one adds is counted by the next; the
 * End User's Turns already running are counted from memory by the caller.
 * Holds left by Turns that never settled are dropped once expired.
 */
export async function reachedLimit(db: Queryable, scope: UsageScope, limits: TurnLimits, liveTurns: number): Promise<LimitHit | undefined> {
  await lockAdmissions(db, scope.organizationID);
  await dropExpiredHolds(db, scope.organizationID);
  return limitHit({ ...(await usageWindows(db, scope)), liveTurns }, limits);
}
