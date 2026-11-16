import { InfraError } from "../types.js";
import type { InfraErrorKind } from "../types.js";

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  random: () => number;
}

interface Retried<T> {
  value: T;
  attempts: number;
  latencyMs: number;
}

const retryableKinds: InfraErrorKind[] = ["rateLimited", "server", "network"];

export function retryAfterFromHeaders(headers: Headers | undefined): number | undefined {
  const seconds = Number(headers?.get("retry-after"));
  if (Number.isFinite(seconds) && seconds > 0) {
    return seconds * 1000;
  }
  return undefined;
}

export function sleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new InfraError("timeout", "Aborted while waiting to retry"));
    });
  });
}

export const defaultRetryPolicy: RetryPolicy = { maxAttempts: 3, baseDelayMs: 1000, sleep, random: Math.random };

function delayFor(error: InfraError, attempt: number, policy: RetryPolicy): number {
  if (error.retryAfterMs !== undefined) {
    return error.retryAfterMs;
  }
  const exponential = policy.baseDelayMs * 2 ** (attempt - 1);
  return Math.round(exponential * (0.5 + policy.random() * 0.5));
}

export async function withRetry<T>(work: () => Promise<T>, policy: RetryPolicy, signal: AbortSignal): Promise<Retried<T>> {
  for (let attempt = 1; ; attempt += 1) {
    const startedAt = performance.now();
    try {
      const value = await work();
      return { value, attempts: attempt, latencyMs: Math.round(performance.now() - startedAt) };
    } catch (error) {
      const retryable = error instanceof InfraError && retryableKinds.includes(error.kind);
      if (!retryable || attempt >= policy.maxAttempts || signal.aborted) {
        throw error;
      }
      await policy.sleep(delayFor(error, attempt, policy), signal);
    }
  }
}
