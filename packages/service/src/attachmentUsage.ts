import type { Queryable } from "./database.js";

export interface AttachmentCharge {
  organizationID: string;
  assistantID: string;
  bytes: number;
  limit: number;
}

export type ChargeOutcome = { charged: true } | { charged: false; retryAt: string };

export const attachmentBudgetExhausted = "attachmentBudgetExhausted";

const utcDay = "(now() AT TIME ZONE 'UTC')::date";

/*
 * Adds the bytes to what the Assistant took in attachments this UTC day, in
 * one statement, and only when the sum stays within the limit: the first
 * charge of a day is gated as a later one is, and two charges at once never
 * pass the limit together. A refused charge adds nothing and answers the
 * start of the next UTC day, from the database's clock.
 */
export async function chargeAttachments(db: Queryable, charge: AttachmentCharge): Promise<ChargeOutcome> {
  const { rows } = await db.query<{ charged: boolean; retry_at: Date }>(
    `WITH charged AS (
       INSERT INTO attachment_usage (organization_id, assistant_id, day, bytes)
       SELECT $1, $2, ${utcDay}, $3::bigint WHERE $3::bigint <= $4::bigint
       ON CONFLICT (assistant_id, day) DO UPDATE SET bytes = attachment_usage.bytes + EXCLUDED.bytes
         WHERE attachment_usage.bytes + EXCLUDED.bytes <= $4::bigint
       RETURNING 1
     )
     SELECT EXISTS (SELECT 1 FROM charged) AS charged,
            (${utcDay} + 1)::timestamp AT TIME ZONE 'UTC' AS retry_at`,
    [charge.organizationID, charge.assistantID, charge.bytes, charge.limit],
  );
  const row = rows[0];
  if (row?.charged) {
    return { charged: true };
  }
  return { charged: false, retryAt: (row?.retry_at ?? new Date()).toISOString() };
}

export const expiredAttachmentUsage = `DELETE FROM attachment_usage WHERE day < ${utcDay} - 1`;
