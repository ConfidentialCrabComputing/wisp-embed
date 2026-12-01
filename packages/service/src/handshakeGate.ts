import { retryAfterSeconds } from "@usewisp/embed-protocol/channelRetryAfter";

export interface HandshakeGateOptions {
  perSecond: number;
  burst: number;
  maxPendingQuotes: number;
  now: () => number;
}

export type GateDecision = { release: () => void } | { retryAfter: string };

export interface HandshakeGate {
  admit: () => GateDecision;
}

export function createHandshakeGate(options: HandshakeGateOptions): HandshakeGate {
  let tokens = options.burst;
  let updatedAt = options.now();
  let pending = 0;
  return {
    admit: () => {
      const now = options.now();
      tokens = Math.min(options.burst, tokens + ((now - updatedAt) / 1000) * options.perSecond);
      updatedAt = now;
      if (pending >= options.maxPendingQuotes) {
        return { retryAfter: "1" };
      }
      if (tokens < 1) {
        return { retryAfter: retryAfterSeconds(now + ((1 - tokens) / options.perSecond) * 1000, now) };
      }
      tokens -= 1;
      pending += 1;
      return {
        release: () => {
          pending -= 1;
        },
      };
    },
  };
}
