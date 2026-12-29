import { z } from "zod";
import { readBounded } from "./boundedBody.js";
const maxRefusalBytes = 16 * 1024;

const refusalSchema = z.object({
  error: z.object({
    type: z.literal("insufficient_quota"),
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

export interface BillingRefusal {
  resetsAt: string | undefined;
}

/*
 * Reads wisp-proxy's 402 body as a refusal of the Organization's Wisp
 * billing: the type insufficient_quota with the code quota_exhausted,
 * not_entitled or balance_required is the Organization's monthly limit,
 * with the time billing says the allowance renews, when it says one in the
 * years 1 to 9999 once in UTC, which PostgreSQL can store. Any other body,
 * billing_unavailable included, is no limit.
 */
export function billingRefusal(text: string): BillingRefusal | undefined {
  const refusal = refusalSchema.safeParse(parseJSON(text));
  if (!refusal.success) {
    return undefined;
  }
  const { resetsAt } = refusal.data.error;
  if (resetsAt === undefined) {
    return { resetsAt };
  }
  const renewal = new Date(resetsAt);
  const year = renewal.getUTCFullYear();
  if (year < 1 || year > 9999) {
    return { resetsAt: undefined };
  }
  return { resetsAt: renewal.toISOString() };
}

export async function billingRefusalOf(response: Response): Promise<BillingRefusal | undefined> {
  const body = await readBounded(response.body, maxRefusalBytes);
  if (typeof body === "string") {
    return undefined;
  }
  return billingRefusal(new TextDecoder().decode(body));
}
