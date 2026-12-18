import { retryAfterSeconds } from "@usewisp/embed-protocol/channelRetryAfter";

export interface IssuanceLimits {
  perSecond: number;
  burst: number;
}

export const defaultBrowserTokenIssuance: IssuanceLimits = { perSecond: 2, burst: 120 };

export interface IssuanceGate {
  admit: (assistantID: string) => { retryAfter: string } | undefined;
}

const maxTrackedAssistants = 10_000;

/*
 * One token bucket per Assistant for the public Session Tokens it issues.
 * A bucket that has refilled to its burst is the same as no bucket, so when
 * too many Assistants are tracked the full ones are dropped.
 */
export function createIssuanceGate(limits: IssuanceLimits, now: () => number = () => performance.now()): IssuanceGate {
  const buckets = new Map<string, { tokens: number; updatedAt: number }>();
  const refilled = (bucket: { tokens: number; updatedAt: number }, at: number) => Math.min(limits.burst, bucket.tokens + ((at - bucket.updatedAt) / 1000) * limits.perSecond);
  return {
    admit: (assistantID) => {
      const at = now();
      if (buckets.size >= maxTrackedAssistants) {
        for (const [trackedID, bucket] of buckets) {
          if (refilled(bucket, at) >= limits.burst) {
            buckets.delete(trackedID);
          }
        }
      }
      const bucket = buckets.get(assistantID) ?? { tokens: limits.burst, updatedAt: at };
      bucket.tokens = refilled(bucket, at);
      bucket.updatedAt = at;
      buckets.set(assistantID, bucket);
      if (bucket.tokens < 1) {
        return { retryAfter: retryAfterSeconds(at + ((1 - bucket.tokens) / limits.perSecond) * 1000, at) };
      }
      bucket.tokens -= 1;
      return undefined;
    },
  };
}
