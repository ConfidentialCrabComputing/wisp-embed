import { retryAfterSeconds } from "@usewisp/embed-protocol/channelRetryAfter";

export interface IssuanceLimits {
  perSecond: number;
  burst: number;
}

export interface BrowserTokenIssuance {
  perChannel: IssuanceLimits;
  global: IssuanceLimits;
  perAssistant: IssuanceLimits;
}

export const defaultBrowserTokenIssuance: BrowserTokenIssuance = { perChannel: { perSecond: 1, burst: 5 }, global: { perSecond: 100, burst: 200 }, perAssistant: { perSecond: 2, burst: 120 } };

export interface IssuanceGate {
  admit: (key: string) => { retryAfter: string } | undefined;
  peek: (key: string) => { retryAfter: string } | undefined;
  refund: (key: string) => void;
}

const maxTrackedKeys = 10_000;

/*
 * One token bucket per key, such as a channel or an Assistant, for the public
 * Session Tokens it issues. Buckets are kept in the order of their last use;
 * past the tracked limit the least recently used one is dropped, which has
 * had the longest to refill.
 */
export function createIssuanceGate(limits: IssuanceLimits, now: () => number = () => performance.now()): IssuanceGate {
  const buckets = new Map<string, { tokens: number; updatedAt: number }>();
  const refilled = (bucket: { tokens: number; updatedAt: number }, at: number) => Math.min(limits.burst, bucket.tokens + ((at - bucket.updatedAt) / 1000) * limits.perSecond);
  const wait = (tokens: number, at: number) => ({ retryAfter: retryAfterSeconds(at + ((1 - tokens) / limits.perSecond) * 1000, at) });
  return {
    admit: (key) => {
      const at = now();
      const bucket = buckets.get(key) ?? { tokens: limits.burst, updatedAt: at };
      bucket.tokens = refilled(bucket, at);
      bucket.updatedAt = at;
      buckets.delete(key);
      buckets.set(key, bucket);
      if (buckets.size > maxTrackedKeys) {
        buckets.delete(buckets.keys().next().value ?? key);
      }
      if (bucket.tokens < 1) {
        return wait(bucket.tokens, at);
      }
      bucket.tokens -= 1;
      return undefined;
    },
    peek: (key) => {
      const bucket = buckets.get(key);
      if (!bucket) {
        return undefined;
      }
      const at = now();
      const tokens = refilled(bucket, at);
      if (tokens < 1) {
        return wait(tokens, at);
      }
      return undefined;
    },
    refund: (key) => {
      const bucket = buckets.get(key);
      if (bucket) {
        bucket.tokens = Math.min(limits.burst, bucket.tokens + 1);
      }
    },
  };
}
