import type { ClipMediaType } from "@usewisp/embed-protocol/dictation";
import { dictationRetrySeconds, maxClipSeconds } from "@usewisp/embed-protocol/dictation";
import { z } from "zod";
import { readBounded } from "./boundedBody.js";
import type { TranscriptionSettings } from "./config.js";
import type { ProxySettings } from "./modelStream.js";
import { organizationHeader, proxyFetch } from "./proxyFetch.js";

export type Transcription =
  | { kind: "text"; text: string; seconds: number }
  | { kind: "overlong"; seconds: number }
  | { kind: "withheld"; seconds: number }
  | { kind: "busy"; retryAfterSeconds: number }
  | { kind: "invalidClip" }
  | { kind: "unavailable" }
  | { kind: "unbilled" };

const rateLimitedRetrySeconds = 5;
const maxAnswerBytes = 256 * 1024;
const unavailable: Transcription = { kind: "unavailable" };
const unbilled: Transcription = { kind: "unbilled" };

const usageSchema = z.object({ seconds: z.number().nonnegative() });

const answerSchema = z.object({
  text: z.string(),
  model: z.string(),
  provider: z.string(),
  upstreamModel: z.string(),
  usage: usageSchema,
});

const errorSchema = z.object({ code: z.string() });

const billedSchema = z.object({ usage: usageSchema });

async function bodyText(response: Response): Promise<string> {
  const body = await readBounded(response.body, maxAnswerBytes);
  if (typeof body === "string") {
    return "";
  }
  return new TextDecoder().decode(body);
}

function errorCode(text: string): string {
  try {
    return errorSchema.parse(JSON.parse(text)).code;
  } catch {
    return "";
  }
}

function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("aborted"));
    }
    signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
}

function refusal(response: Response, text: string, arrivedAt: number): Transcription {
  const code = errorCode(text);
  if (response.status === 429 && code === "busy") {
    const seconds = dictationRetrySeconds(response.headers.get("retry-after"), arrivedAt);
    if (seconds === undefined) {
      return unbilled;
    }
    return { kind: "busy", retryAfterSeconds: seconds };
  }
  if (response.status === 429 && code === "rate_limited") {
    return { kind: "busy", retryAfterSeconds: rateLimitedRetrySeconds };
  }
  if ([400, 413, 415, 422].includes(response.status) && code !== "invalid_request") {
    return { kind: "invalidClip" };
  }
  if (response.status >= 400 && response.status < 500) {
    return unbilled;
  }
  return unavailable;
}

/*
 * Sends a clip to the proxy's one configured transcription model, as a
 * multipart file and model without language or prompt, under the service's
 * proxy credential and the Organization's Clerk organization ID when it has
 * one, within the transcription timeout and the caller's signal. Redirects,
 * every failure the proxy reports and any answer that does not name the
 * configured model, provider and upstream model end without text and
 * without the proxy's body; a success whose identity or text is wrong still
 * keeps its billed seconds for the ledger. Busy carries its retry time in
 * whole seconds, and billed seconds over the clip limit withhold the text.
 * Unbilled means that the clip was not sent, as the caller had already gone
 * or wisp-proxy was not attested, or that wisp-proxy refused it with a 4xx
 * answer, which bills nothing, even when the body of that answer never ends;
 * unavailable means that the provider may have billed it.
 */
export async function transcribe(proxy: ProxySettings, settings: TranscriptionSettings, clip: { mediaType: ClipMediaType; bytes: Uint8Array<ArrayBuffer> }, signal: AbortSignal, clerkOrganizationID: string | undefined): Promise<Transcription> {
  if (signal.aborted) {
    return unbilled;
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(settings.timeoutMs)]);
  const aborted = untilAborted(deadline);
  aborted.catch(() => undefined);
  const form = new FormData();
  form.append("model", settings.modelID);
  form.append("file", new Blob([clip.bytes], { type: clip.mediaType }), `clip.${clip.mediaType.slice("audio/".length)}`);
  let sending: Promise<Response>;
  try {
    sending = proxyFetch(proxy, "/v1/audio/transcriptions", { method: "POST", headers: { "x-wisp-proxy-auth": proxy.authorization, ...organizationHeader(clerkOrganizationID) }, body: form, redirect: "manual", signal: deadline });
  } catch {
    return unbilled;
  }
  sending.catch(() => undefined);
  try {
    const response = await Promise.race([sending, aborted]);
    const arrivedAt = Date.now();
    if (!response.ok) {
      const reason = await Promise.race([bodyText(response), aborted]).catch(() => "");
      return refusal(response, reason, arrivedAt);
    }
    const text = await Promise.race([bodyText(response), aborted]);
    const body: unknown = JSON.parse(text);
    const billed = billedSchema.safeParse(body);
    if (!billed.success) {
      return unavailable;
    }
    const answer = answerSchema.safeParse(body);
    if (!answer.success || answer.data.model !== settings.modelID || answer.data.provider !== settings.provider || answer.data.upstreamModel !== settings.upstreamModel) {
      return { kind: "withheld", seconds: billed.data.usage.seconds };
    }
    if (answer.data.usage.seconds > maxClipSeconds) {
      return { kind: "overlong", seconds: answer.data.usage.seconds };
    }
    return { kind: "text", text: answer.data.text, seconds: answer.data.usage.seconds };
  } catch {
    return unavailable;
  }
}
