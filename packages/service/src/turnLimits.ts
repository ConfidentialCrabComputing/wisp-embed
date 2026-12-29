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

export const exceedsAssistantBudget = "exceedsAssistantBudget";

export type AdmissionRefusal = LimitHit | typeof exceedsAssistantBudget;

interface Admission {
  liveTurns: () => LiveTurns;
  proposedTokens: number;
}

export type TurnLimits = Pick<AssistantLimits, "tokensPerEndUserPerDay" | "concurrentTurnsPerEndUser" | "tokensPerDay" | "tokensPerMonth" | "concurrentTurns" | "attachmentBytesPerDay">;

/*
 * Says when the holds on the Assistant free at least the tokens asked: the
 * holds of Turns admitted here and still running go soon, so their tokens
 * count from the concurrency retry time; the other holds, of title calls or
 * left by a Turn that a restart ended, go when they expire, earliest first.
 * Undefined when all the holds together free too few.
 */
function holdsFreeAt(windows: UsageWindows, tokens: number): string | undefined {
  const running = new Set(windows.liveTurns.assistantTurnIDs);
  let freed = 0;
  for (const hold of windows.assistantHolds.filter((candidate) => running.has(candidate.turnID))) {
    freed += hold.tokens;
  }
  if (freed >= tokens) {
    return windows.concurrencyRetryAt;
  }
  for (const hold of windows.assistantHolds.filter((candidate) => !running.has(candidate.turnID))) {
    freed += hold.tokens;
    if (freed < tokens) {
      continue;
    }
    if (hold.expiresAt > windows.concurrencyRetryAt) {
      return hold.expiresAt;
    }
    return windows.concurrencyRetryAt;
  }
  return undefined;
}

function capRetryAt(cap: number | undefined, used: number, windows: UsageWindows, proposedTokens: number, windowEnd: string): string | undefined {
  if (cap === undefined || used + proposedTokens <= cap) {
    return undefined;
  }
  const freedAt = holdsFreeAt(windows, used + proposedTokens - cap);
  if (freedAt === undefined || freedAt > windowEnd) {
    return windowEnd;
  }
  return freedAt;
}

export function fitsAssistantCaps(windows: Pick<UsageWindows, "assistantDayUsed" | "assistantMonthUsed">, limits: TurnLimits, tokens: number): boolean {
  return !overCap(limits.tokensPerMonth, windows.assistantMonthUsed, tokens) && !overCap(limits.tokensPerDay, windows.assistantDayUsed, tokens);
}

function overCap(cap: number | undefined, used: number, tokens: number): boolean {
  return cap !== undefined && used + tokens > cap;
}

export function capsAssistantTokens(limits: TurnLimits): boolean {
  return limits.tokensPerDay !== undefined || limits.tokensPerMonth !== undefined;
}

/*
 * Picks what refuses a Turn, the Organization's limit first. A Turn whose
 * own hold is larger than one of the Assistant's caps can never fit it, and
 * is refused as such, with no retry time. Otherwise the Assistant's caps
 * count the tokens the Turn would hold on top of what is used and held, so a
 * Turn that fits exactly is admitted, and a refused Turn retries when the
 * holds free enough tokens, or else when the window ends. The other limits
 * refuse once what is used and held reaches them.
 */
export function limitHit(windows: UsageWindows, limits: TurnLimits, proposedTokens: number): AdmissionRefusal | undefined {
  if (windows.organizationUsed >= windows.organizationLimit) {
    return { scope: "organizationMonth", retryAt: windows.monthEnd };
  }
  if (overCap(limits.tokensPerMonth, 0, proposedTokens) || overCap(limits.tokensPerDay, 0, proposedTokens)) {
    return exceedsAssistantBudget;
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
  if (limits.concurrentTurns !== undefined && windows.liveTurns.assistantTurnIDs.length >= limits.concurrentTurns) {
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
export async function reachedLimit(db: Queryable, scope: UsageScope, limits: TurnLimits, admission: Admission): Promise<AdmissionRefusal | undefined> {
  await lockAdmissions(db, scope.organizationID);
  await dropExpiredHolds(db, scope.organizationID);
  return limitNow(db, scope, limits, admission);
}

/*
 * Reads the limits without the admission lock, so a Turn that would be
 * refused anyway is refused before it writes anything large. Expired holds
 * are not counted. Only the locked check admits a Turn.
 */
export async function limitNow(db: Queryable, scope: UsageScope, limits: TurnLimits, admission: Admission): Promise<AdmissionRefusal | undefined> {
  return limitHit({ ...(await usageWindows(db, scope, capsAssistantTokens(limits))), liveTurns: admission.liveTurns() }, limits, admission.proposedTokens);
}
