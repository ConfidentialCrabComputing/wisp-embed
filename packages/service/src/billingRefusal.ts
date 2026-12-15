import { z } from "zod";
import { readBounded } from "./boundedBody.js";
import type { LimitHit } from "./turnLimits.js";

const maxRefusalBytes = 16 * 1024;

const refusalSchema = z.object({
  error: z.object({
    code: z.enum(["quota_exhausted", "not_entitled", "balance_required"]),
    resetsAt: z.iso.datetime({ offset: true }).optional().catch(undefined),
  }),
});

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/*
 * Reads wisp-proxy's 402 body as a refusal of the Organization's Wisp
 * billing: the codes quota_exhausted, not_entitled and balance_required
 * are the Organization's monthly limit, to retry when billing says the
 * allowance renews, else at the start of the next UTC month. A renewal
 * time that is not in the future counts as missing. Any other body,
 * billing_unavailable included, is no limit.
 */
export function billingLimit(text: string, now: Date): LimitHit | undefined {
  const refusal = refusalSchema.safeParse(parseJSON(text));
  if (!refusal.success) {
    return undefined;
  }
  const { resetsAt } = refusal.data.error;
  if (resetsAt === undefined || new Date(resetsAt) <= now) {
    return { scope: "organizationMonth", retryAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString() };
  }
  return { scope: "organizationMonth", retryAt: new Date(resetsAt).toISOString() };
}

export async function billingLimitOf(response: Response): Promise<LimitHit | undefined> {
  const body = await readBounded(response.body, maxRefusalBytes);
  if (typeof body === "string") {
    return undefined;
  }
  return billingLimit(new TextDecoder().decode(body), new Date());
}
