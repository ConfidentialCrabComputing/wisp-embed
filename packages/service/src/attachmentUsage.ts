import type { Queryable } from "./database.js";

export interface AttachmentCharge {
  organizationID: string;
  assistantID: string;
  bytes: number;
  limit: number;
}

export type ChargeOutcome = { state: "charged" } | { state: "exhausted"; retryAt: string } | { state: "exceedsBudget" };

export const attachmentBudgetExhausted = "attachmentBudgetExhausted";

export const attachmentExceedsAssistantBudget = "attachmentExceedsAssistantBudget";

export function retryAfterSeconds(retryAt: string): string {
  return String(Math.max(1, Math.ceil((Date.parse(retryAt) - Date.now()) / 1000)));
}

const utcDay = "(now() AT TIME ZONE 'UTC')::date";

/*
 * Adds the bytes to what the Assistant took in attachments this UTC day, in
 * one statement, and only when the sum stays within the limit, so two
 * charges at once never pass the limit together. A refused charge adds
 * nothing and answers the start of the next UTC day, from the database's
 * clock. A charge larger than the whole limit can never fit, so it is
 * refused as such, with no retry time.
 */
export async function chargeAttachments(db: Queryable, charge: AttachmentCharge): Promise<ChargeOutcome> {
  if (charge.bytes > charge.limit) {
    return { state: "exceedsBudget" };
  }
  const { rows } = await db.query<{ charged: boolean; retryAt: Date }>(
    `WITH charged AS (
       INSERT INTO attachment_usage (organization_id, assistant_id, day, bytes)
       VALUES ($1, $2, ${utcDay}, $3)
       ON CONFLICT (assistant_id, day) DO UPDATE SET bytes = attachment_usage.bytes + EXCLUDED.bytes
         WHERE attachment_usage.bytes + EXCLUDED.bytes <= $4::bigint
       RETURNING 1
     )
     SELECT EXISTS (SELECT 1 FROM charged) AS charged,
            (${utcDay} + 1)::timestamp AT TIME ZONE 'UTC' AS "retryAt"`,
    [charge.organizationID, charge.assistantID, charge.bytes, charge.limit],
  );
  return outcomeOf(rows[0]);
}

function outcomeOf(row: { charged: boolean; retryAt: Date } | undefined): ChargeOutcome {
  if (row?.charged) {
    return { state: "charged" };
  }
  return { state: "exhausted", retryAt: (row?.retryAt ?? new Date()).toISOString() };
}

/*
 * Says, without writing or locking, whether the bytes would fit what the
 * Assistant has left this UTC day, so a message that cannot fit is refused
 * before its images are written. It answers like a charge; the charge in the
 * admission transaction stays the authority when two messages race.
 */
export async function attachmentsFit(db: Queryable, charge: AttachmentCharge): Promise<ChargeOutcome> {
  if (charge.bytes > charge.limit) {
    return { state: "exceedsBudget" };
  }
  const { rows } = await db.query<{ charged: boolean; retryAt: Date }>(
    `SELECT coalesce((SELECT bytes FROM attachment_usage WHERE assistant_id = $1 AND day = ${utcDay}), 0) + $2 <= $3::bigint AS charged,
            (${utcDay} + 1)::timestamp AT TIME ZONE 'UTC' AS "retryAt"`,
    [charge.assistantID, charge.bytes, charge.limit],
  );
  return outcomeOf(rows[0]);
}

export const expiredAttachmentUsage = `DELETE FROM attachment_usage WHERE day < ${utcDay} - 1`;
