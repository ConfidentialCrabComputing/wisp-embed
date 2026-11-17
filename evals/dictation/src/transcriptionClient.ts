import { z } from "zod";
import type { Clip } from "./dataset.js";
import { referenceVariants } from "./normalization.js";

export type InfraErrorKind = "rateLimited" | "server" | "network" | "timeout" | "unverified" | "request" | "malformedResponse" | "servedModelMismatch" | "usageMismatch" | "emptyTranscript";

export class InfraError extends Error {
  constructor(
    readonly kind: InfraErrorKind,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export interface Transcription {
  text: string;
  servedModel: string;
  provider: string;
  upstreamModel: string;
  seconds: number;
  cost: number;
  latencyMs: number;
  attempts: number;
}

export interface TranscriptionClient {
  readonly model: string;
  transcribe(clip: Clip, audio: Uint8Array<ArrayBuffer>, signal: AbortSignal, maxAttempts: number): Promise<Transcription>;
}

interface RetryPolicy {
  baseDelayMs: number;
  sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

export interface ServedIdentity {
  modelID: string;
  provider: string;
  upstreamModel: string;
}

export interface ProxyOptions {
  baseURL: string;
  model: string;
  expected: ServedIdentity;
  headers: Record<string, string>;
  retry: RetryPolicy;
}

const responseSchema = z.object({
  text: z.string(),
  model: z.string(),
  provider: z.string().min(1),
  upstreamModel: z.string().min(1),
  usage: z.object({ seconds: z.number().nonnegative(), cost: z.number().nonnegative() }),
});

const errorSchema = z.object({ code: z.string() }).partial();

const retryableKinds: InfraErrorKind[] = ["rateLimited", "server", "network"];

function retryAfterMs(response: Response): number | undefined {
  const value = response.headers.get("retry-after") ?? "";
  if (/^\d+$/.test(value)) {
    return Number(value) * 1000;
  }
  const date = Date.parse(value);
  if (Number.isFinite(date)) {
    return Math.max(0, date - Date.now());
  }
  return undefined;
}

async function failureOf(response: Response): Promise<InfraError> {
  const parsed = errorSchema.safeParse(await response.json().catch(() => ({})));
  const code = parsed.data?.code ?? "";
  if (response.status === 429) {
    return new InfraError("rateLimited", `HTTP 429 ${code}`, retryAfterMs(response));
  }
  if (code === "unverified") {
    return new InfraError("unverified", `HTTP ${response.status} unverified`);
  }
  if (response.status === 504) {
    return new InfraError("timeout", "HTTP 504");
  }
  if (response.status >= 500) {
    return new InfraError("server", `HTTP ${response.status} ${code}`);
  }
  return new InfraError("request", `HTTP ${response.status} ${code}`);
}

async function attempt(options: ProxyOptions, clip: Clip, audio: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<Omit<Transcription, "attempts">> {
  const form = new FormData();
  form.append("model", options.expected.modelID);
  form.append("file", new Blob([audio], { type: `audio/${clip.container}` }), `audio.${clip.container}`);
  const startedAt = performance.now();
  let response: Response;
  let body: string;
  try {
    response = await fetch(`${options.baseURL.replace(/\/$/, "")}/v1/audio/transcriptions`, { method: "POST", headers: options.headers, body: form, signal, redirect: "error" });
    if (!response.ok) {
      throw await failureOf(response);
    }
    body = await response.text();
  } catch (error) {
    if (error instanceof InfraError) {
      throw error;
    }
    if (signal.aborted) {
      throw new InfraError("timeout", "The request was aborted");
    }
    throw new InfraError("network", String(error));
  }
  const latencyMs = performance.now() - startedAt;
  let parsed: z.infer<typeof responseSchema>;
  try {
    parsed = responseSchema.parse(JSON.parse(body));
  } catch {
    throw new InfraError("malformedResponse", "The response did not match the transcription shape");
  }
  const expected = options.expected;
  if (parsed.model !== expected.modelID || parsed.provider !== expected.provider || parsed.upstreamModel !== expected.upstreamModel) {
    throw new InfraError("servedModelMismatch", `Expected ${expected.modelID} (${expected.provider} ${expected.upstreamModel}), got ${parsed.model} (${parsed.provider} ${parsed.upstreamModel})`);
  }
  if (parsed.usage.seconds <= 0 || Math.abs(parsed.usage.seconds - clip.durationSeconds) > Math.max(2, clip.durationSeconds * 0.25)) {
    throw new InfraError("usageMismatch", `Billed ${parsed.usage.seconds} s for a ${clip.durationSeconds} s clip`);
  }
  return { text: parsed.text, servedModel: parsed.model, provider: parsed.provider, upstreamModel: parsed.upstreamModel, seconds: parsed.usage.seconds, cost: parsed.usage.cost, latencyMs };
}

export function createProxyClient(options: ProxyOptions): TranscriptionClient {
  return {
    model: options.model,
    async transcribe(clip, audio, signal, maxAttempts) {
      for (let attempts = 1; ; attempts += 1) {
        try {
          return { ...(await attempt(options, clip, audio, signal)), attempts };
        } catch (error) {
          const retryable = error instanceof InfraError && retryableKinds.includes(error.kind);
          if (!retryable || attempts >= maxAttempts || signal.aborted) {
            throw error;
          }
          await options.retry.sleep(error.retryAfterMs ?? options.retry.baseDelayMs * 2 ** (attempts - 1), signal).catch(() => undefined);
        }
      }
    },
  };
}

export function createScriptedClient(kind: "oracle" | "null"): TranscriptionClient {
  return {
    model: kind,
    async transcribe(clip) {
      let text = "";
      if (kind === "oracle") {
        text = referenceVariants(clip.reference)[0] ?? "";
      }
      return { text, servedModel: kind, provider: "scripted", upstreamModel: kind, seconds: clip.durationSeconds, cost: 0, latencyMs: 0, attempts: 1 };
    },
  };
}
