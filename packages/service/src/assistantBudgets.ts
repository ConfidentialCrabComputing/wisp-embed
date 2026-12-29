import type { Principal } from "./apiKeys.js";
import { listAssistantLimits } from "./assistants.js";
import type { AssistantLimits } from "./assistantDocument.js";
import type { Queryable } from "./database.js";
import type { Keyring } from "./rootKey.js";
import type { RunningTurns } from "./runningTurns.js";
import { capsAssistantTokens } from "./turnLimits.js";
import { utcBounds } from "./usageLedger.js";

export interface TokenBudget {
  limit: number;
  usedTokens: number;
  heldTokens: number;
  remainingTokens: number;
  resetsAt: string;
}

export interface AssistantBudget {
  assistantID: string;
  day: TokenBudget | null;
  month: TokenBudget | null;
  concurrentTurns: { limit: number; running: number } | null;
  organizationBindsFirst: boolean;
}

export interface AssistantBudgets {
  budgets: AssistantBudget[];
  unavailable: string[];
}

interface BudgetRow {
  assistant_id: string;
  day_used: string;
  month_used: string;
  held: string;
  day_end: Date;
  month_end: Date;
}

function tokenBudget(limit: number | undefined, used: string, held: string, resetsAt: Date): TokenBudget | null {
  if (limit === undefined) {
    return null;
  }
  const usedTokens = Number(used);
  const heldTokens = Number(held);
  return { limit, usedTokens, heldTokens, remainingTokens: Math.max(0, limit - usedTokens - heldTokens), resetsAt: resetsAt.toISOString() };
}

function organizationBindsFirst(organizationRemaining: number, budgets: (TokenBudget | null)[]): boolean {
  const capped = budgets.filter((budget) => budget !== null);
  return capped.length > 0 && organizationRemaining <= Math.min(...capped.map((budget) => budget.remainingTokens));
}

/*
 * Reads, for each Assistant the principal sees that caps its tokens or its
 * concurrent Turns, what this UTC day and month used and hold on the whole
 * Assistant against its caps, and the Turns running on it in this process.
 * The Organization binds first when what it leaves this month is no more
 * than what the Assistant's tightest token cap leaves, and never for an
 * Assistant without token caps. An Assistant whose document fails its
 * integrity check is named unavailable, its caps unknown.
 */
export async function readAssistantBudgets(db: Queryable, keyring: Keyring, runningTurns: RunningTurns, principal: Principal, organizationRemaining: number): Promise<AssistantBudgets> {
  const read = await listAssistantLimits(db, keyring, principal);
  const unavailable = read.filter((assistant) => "unreadable" in assistant).map((assistant) => assistant.assistantID);
  const capped = read.filter((assistant): assistant is { assistantID: string; limits: AssistantLimits } => "limits" in assistant && (capsAssistantTokens(assistant.limits) || assistant.limits.concurrentTurns !== undefined));
  if (capped.length === 0) {
    return { budgets: [], unavailable };
  }
  const { rows } = await db.query<BudgetRow>(
    `WITH bounds AS (${utcBounds})
     SELECT a.assistant_id::text AS assistant_id,
            (SELECT coalesce(sum(input_tokens + output_tokens), 0) FROM usage_records u
              WHERE u.organization_id = $1 AND u.assistant_id = a.assistant_id AND u.created_at >= b.day_start AND u.created_at < b.day_end)::text AS day_used,
            (SELECT coalesce(sum(input_tokens + output_tokens), 0) FROM usage_records u
              WHERE u.organization_id = $1 AND u.assistant_id = a.assistant_id AND u.created_at >= b.month_start AND u.created_at < b.month_end)::text AS month_used,
            (SELECT coalesce(sum(tokens), 0) FROM usage_holds h WHERE h.organization_id = $1 AND h.assistant_id = a.assistant_id AND h.expires_at > now())::text AS held,
            b.day_end, b.month_end
       FROM unnest($2::uuid[]) AS a(assistant_id), bounds b`,
    [principal.organizationID, capped.map((assistant) => assistant.assistantID)],
  );
  const byID = new Map(rows.map((row) => [row.assistant_id, row]));
  const budgets = capped.flatMap(({ assistantID, limits }) => {
    const row = byID.get(assistantID);
    if (!row) {
      return [];
    }
    const day = tokenBudget(limits.tokensPerDay, row.day_used, row.held, row.day_end);
    const month = tokenBudget(limits.tokensPerMonth, row.month_used, row.held, row.month_end);
    let concurrentTurns = null;
    if (limits.concurrentTurns !== undefined) {
      concurrentTurns = { limit: limits.concurrentTurns, running: runningTurns.runningOn(principal.organizationID, assistantID) };
    }
    return [{ assistantID, day, month, concurrentTurns, organizationBindsFirst: organizationBindsFirst(organizationRemaining, [day, month]) }];
  });
  return { budgets, unavailable };
}
