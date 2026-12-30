export interface StartRate {
  burst: number;
  perSecond: number;
}

export interface StartRates {
  endUser: StartRate;
  publicAssistant: StartRate;
  publicClip: StartRate;
  organization: StartRate;
  provider: StartRate;
}

export const defaultStartRates: StartRates = {
  endUser: { burst: 6, perSecond: 0.1 },
  publicAssistant: { burst: 12, perSecond: 0.2 },
  publicClip: { burst: 30, perSecond: 1 },
  organization: { burst: 120, perSecond: 2 },
  provider: { burst: 600, perSecond: 10 },
};

interface Bucket {
  tokens: number;
  at: number;
}

const sweepSize = 10_000;

/*
 * Token buckets for realtime starts, per End User, per Organization and for
 * the provider: a start takes one token from each, or from none and answers
 * how many seconds until each has one again. An Assistant without a backend,
 * whose every Browser Key is a new End User, also has a bucket of its own,
 * taken apart and first, so its visitors draw on the shared buckets at its
 * rate at most. Its clips have one more bucket, apart from its starts, so a
 * start refused for want of tokens can still fall back to a clip. A bucket
 * back to full is the same as no bucket, so full ones are dropped once the
 * map grows.
 */
export function createStartLimits(rates: StartRates, now: () => number = Date.now) {
  const buckets = new Map<string, Bucket>();
  const tokensOf = (key: string, rate: StartRate, at: number) => {
    const bucket = buckets.get(key);
    if (!bucket) {
      return rate.burst;
    }
    return Math.min(rate.burst, bucket.tokens + ((at - bucket.at) / 1000) * rate.perSecond);
  };
  const sweep = (at: number) => {
    for (const key of buckets.keys()) {
      const rate = rateOf(key);
      if (tokensOf(key, rate, at) >= rate.burst) {
        buckets.delete(key);
      }
    }
  };
  const rateOf = (key: string) => {
    if (key.startsWith("u/")) {
      return rates.endUser;
    }
    if (key.startsWith("a/")) {
      return rates.publicAssistant;
    }
    if (key.startsWith("c/")) {
      return rates.publicClip;
    }
    if (key.startsWith("o/")) {
      return rates.organization;
    }
    return rates.provider;
  };
  const takeAll = (keys: string[]): number | undefined => {
    const at = now();
    const levels = keys.map((key) => {
      const rate = rateOf(key);
      return { key, rate, tokens: tokensOf(key, rate, at) };
    });
    const waits = levels.map((level) => (1 - level.tokens) / level.rate.perSecond).filter((seconds) => seconds > 0);
    if (waits.length > 0) {
      return Math.ceil(Math.max(...waits));
    }
    for (const level of levels) {
      buckets.set(level.key, { tokens: level.tokens - 1, at });
    }
    if (buckets.size > sweepSize) {
      sweep(at);
    }
    return undefined;
  };
  return {
    take: (organizationID: string, endUser: string): number | undefined => takeAll([`u/${organizationID}/${endUser}`, `o/${organizationID}`, "p/"]),
    takePublic: (organizationID: string, assistantID: string): number | undefined => takeAll([`a/${organizationID}/${assistantID}`]),
    takePublicClip: (organizationID: string, assistantID: string): number | undefined => takeAll([`c/${organizationID}/${assistantID}`]),
  };
}
