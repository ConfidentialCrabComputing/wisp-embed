import { estimatedTokens } from "./contextWindow.js";
import type { UsageRecord } from "./usageLedger.js";

export interface ReportedUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export interface UsageMeter {
  started: boolean;
  outputBytes: number;
  reasoningBytes: number;
  outputBudget?: number;
  minimumOutputTokens?: number;
  reported?: ReportedUsage;
  providerID?: string;
  requestedAt?: number;
  firstTokenAt?: number;
  lastTokenAt?: number;
}

type MeteredUsage = Pick<UsageRecord, "inputTokens" | "cachedInputTokens" | "outputTokens" | "estimated">;

const maxPlausibleTokens = 100_000_000;

export function createMeter(): UsageMeter {
  return { started: false, outputBytes: 0, reasoningBytes: 0 };
}

function count(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= maxPlausibleTokens) {
    return Math.trunc(value);
  }
  return undefined;
}

function field(value: unknown, name: string): unknown {
  if (typeof value === "object" && value !== null && name in value) {
    return (value as Record<string, unknown>)[name];
  }
  return undefined;
}

/*
 * The usage a provider reported, read as wisp-proxy reads it: prompt and
 * completion tokens are required counts, truncated to whole tokens, and
 * cached input, under any of its three names, is a subset of the input, so
 * it is clamped to it. Anything else is no report at all.
 */
export function reportedUsage(raw: unknown): ReportedUsage | undefined {
  const inputTokens = count(field(raw, "prompt_tokens"));
  const outputTokens = count(field(raw, "completion_tokens"));
  if (inputTokens === undefined || outputTokens === undefined) {
    return undefined;
  }
  const cached = count(field(field(raw, "prompt_tokens_details"), "cached_tokens")) ?? count(field(raw, "cached_tokens")) ?? count(field(raw, "cache_read_input_tokens")) ?? 0;
  return { inputTokens, cachedInputTokens: Math.min(cached, inputTokens), outputTokens };
}

export function meteredUsage(meter: UsageMeter, estimatedInputTokens: number): MeteredUsage | undefined {
  if (!meter.started) {
    return undefined;
  }
  if (meter.reported) {
    return { ...meter.reported, estimated: false };
  }
  const withReasoning = estimatedTokens(meter.outputBytes + meter.reasoningBytes);
  const reasoningCapped = Math.min(withReasoning, meter.outputBudget ?? withReasoning);
  return { inputTokens: estimatedInputTokens, cachedInputTokens: 0, outputTokens: Math.max(estimatedTokens(meter.outputBytes), reasoningCapped, meter.minimumOutputTokens ?? 0), estimated: true };
}
