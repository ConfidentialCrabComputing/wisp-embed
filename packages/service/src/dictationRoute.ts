import { randomUUID } from "node:crypto";
import { clipMediaTypes, maxClipBytes, maxClipSeconds } from "@usewisp/embed-protocol/dictation";
import type { ClipMediaType } from "@usewisp/embed-protocol/dictation";
import type { Hono } from "hono";
import type pg from "pg";
import { declaredTooLarge, readBounded } from "./boundedBody.js";
import { requireSessionToken } from "./browserAccess.js";
import { clipSeconds, hasClipSignature } from "./clipDuration.js";
import { retryAfterSeconds } from "./attachmentUsage.js";
import { inTransaction, withRetries } from "./database.js";
import { dictationBudgetExhausted, dictationExceedsAssistantBudget, dropOtherDays, settleSeconds, takeSeconds } from "./dictationUsage.js";
import type { SecondsTake } from "./dictationUsage.js";
import type { AppContext, Environment, Http } from "./http.js";
import type { ProxySettings } from "./modelStream.js";
import { parseUUID } from "./fieldSchemas.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import { clerkOrganizationOf } from "./organizations.js";
import type { RealtimeDictations } from "./realtimeDictations.js";
import { ownerOf } from "./realtimeOwner.js";
import type { Keyring } from "./rootKey.js";
import { transcribe } from "./transcription.js";
import type { TranscriptionSettings } from "./config.js";
import { recordDictation } from "./usageLedger.js";

const dictationRoute = "/v1/assistants/:assistantID/dictations";
const recordAttempts = 3;
const recordRetryMs = 100;
const maxPublicClipsInFlight = 4;
const publicClipsInFlightRetrySeconds = 1;
const minimumAudioBytesPerSecond = 750;

function estimateOn(today: string, heldDay: string, estimate: number): number {
  if (today !== heldDay) {
    return 0;
  }
  return estimate;
}

function clipMediaType(header: string | undefined): ClipMediaType | undefined {
  const base = (header ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return clipMediaTypes.find((mediaType) => mediaType === base);
}

/*
 * Transcribes one dictated clip for an End User of an Assistant with
 * dictation on: refused before its body is read when dictation is off, then
 * checked for its media type, size, container signature and a duration read
 * from its timestamps, all before the proxy is called. One dictation, clip or
 * realtime, runs at a time per End User of an Organization in this process;
 * a clip that replaces a realtime start that was not accepted names it, and
 * once the clip passes these checks, that realtime dictation ends and keeps
 * its mark. With a daily allowance, the clip then holds its read duration
 * in whole seconds; past the allowance it is refused with the next UTC
 * midnight. The hold becomes the billed seconds, which may pass it since
 * the timestamps are the client's word, and nothing when the provider
 * answered busy or refused the clip, when wisp-proxy refused it with a 4xx
 * answer, or when the clip was not sent. When the answer is unknown, the
 * hold stays; on an Assistant without a backend it grows to one second for
 * every 750 bytes of the clip, as wisp-proxy holds, at most the clip limit
 * and what the allowance leaves that day. Before its body is read, a clip
 * of an Assistant without a backend takes one of the Assistant's 4 places
 * in flight, then a token of its own clip bucket, and is refused as busy
 * with a retry time when either is empty.
 * Billed seconds are recorded in the ledger before any text is returned;
 * audio and text stay in this request's memory.
 */
export function registerDictationRoute(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: pg.Pool; sessionTokenKey: Buffer; keyring: Keyring; proxy: ProxySettings; transcription: TranscriptionSettings; memberAuth: MemberAuthSettings | undefined; realtime: RealtimeDictations },
): void {
  const { places, takePublicClip } = dependencies.realtime;
  const clipsInFlight = new Map<string, number>();
  const busy = (context: AppContext, retryAfterSeconds: number) => {
    context.header("retry-after", String(retryAfterSeconds));
    return http.fail(context, 503, "busy");
  };
  const leaveFlight = (assistantID: string) => {
    const count = (clipsInFlight.get(assistantID) ?? 1) - 1;
    if (count === 0) {
      clipsInFlight.delete(assistantID);
      return;
    }
    clipsInFlight.set(assistantID, count);
  };
  const transcribeClip = async (context: AppContext, mediaType: ClipMediaType, replacedID: string | undefined) => {
    const { assistant, scope } = context.get("admission");
    const bytes = await readBounded(context.req.raw.body, maxClipBytes);
    if (bytes === "tooLarge") {
      return http.fail(context, 413, "clipTooLong");
    }
    if (bytes === "unreadable" || bytes.length === 0 || !hasClipSignature(mediaType, bytes)) {
      return http.fail(context, 400, "invalidClip");
    }
    const seconds = clipSeconds(mediaType, bytes);
    if (seconds === undefined) {
      return http.fail(context, 400, "invalidClip");
    }
    if (seconds > maxClipSeconds) {
      return http.fail(context, 413, "clipTooLong");
    }
    const limit = assistant.document.limits.dictationSecondsPerDay;
    const declared = Math.max(1, Math.ceil(seconds));
    if (limit !== undefined && declared > limit) {
      return http.fail(context, 409, dictationExceedsAssistantBudget);
    }
    if (replacedID) {
      dependencies.realtime.end(ownerOf(scope, replacedID), false);
    }
    const key = ownerOf(scope, "").place;
    if (!places.take(key)) {
      return http.fail(context, 409, "dictationInProgress");
    }
    try {
      const dictationID = randomUUID();
      let charged: { day: string; take: SecondsTake } | undefined;
      if (limit !== undefined) {
        const take: SecondsTake = { organizationID: scope.organizationID, assistantID: scope.assistantID, operationID: dictationID, wanted: () => declared, least: declared, limit };
        let tries = 0;
        const grant = await withRetries(
          () => {
            tries += 1;
            return inTransaction(dependencies.pool, (client) => takeSeconds(client, take));
          },
          recordAttempts,
          recordRetryMs,
        );
        if (!grant) {
          await dropOtherDays(dependencies.pool, dictationID, []).catch(() => undefined);
          return http.fail(context, 502, "dictationUnavailable");
        }
        if (tries > 1) {
          await dropOtherDays(dependencies.pool, dictationID, [grant.day]).catch(() => undefined);
        }
        if (grant.granted < declared) {
          context.header("retry-after", retryAfterSeconds(grant.retryAt));
          return http.reply(context, 429, { error: dictationBudgetExhausted, retryAt: grant.retryAt });
        }
        charged = { day: grant.day, take };
      }
      const settle = async (billed: number) => {
        if (charged) {
          const day = charged.day;
          await withRetries(() => settleSeconds(dependencies.pool, dictationID, day, billed), recordAttempts, recordRetryMs);
        }
      };
      const organization = await withRetries(() => clerkOrganizationOf(dependencies.pool, scope.organizationID, dependencies.memberAuth).then((clerkOrganizationID) => ({ clerkOrganizationID })), recordAttempts, recordRetryMs);
      if (!organization) {
        await settle(0);
        return http.fail(context, 502, "dictationUnavailable");
      }
      const result = await transcribe(dependencies.proxy, dependencies.transcription, { mediaType, bytes: new Uint8Array(bytes) }, context.req.raw.signal, organization.clerkOrganizationID);
      if (result.kind === "busy") {
        await settle(0);
        return busy(context, result.retryAfterSeconds);
      }
      if (result.kind === "invalidClip") {
        await settle(0);
        return http.fail(context, 400, "invalidClip");
      }
      if (result.kind === "unbilled") {
        await settle(0);
        return http.fail(context, 502, "dictationUnavailable");
      }
      if (result.kind === "unavailable") {
        if (charged && assistant.document.access === "noBackend") {
          const { day, take } = charged;
          const estimate = Math.min(maxClipSeconds, Math.ceil(bytes.length / minimumAudioBytesPerSecond));
          const raise = { ...take, wanted: (today: string) => estimateOn(today, day, estimate), least: 0 };
          await withRetries(() => inTransaction(dependencies.pool, (client) => takeSeconds(client, raise)), recordAttempts, recordRetryMs);
        }
        return http.fail(context, 502, "dictationUnavailable");
      }
      await settle(Math.ceil(result.seconds));
      const recorded = await withRetries(() => recordDictation(dependencies.pool, scope, dictationID, dependencies.transcription.modelID, result.seconds).then(() => true), recordAttempts, recordRetryMs);
      if (!recorded) {
        return http.fail(context, 502, "dictationUnavailable");
      }
      if (result.kind === "overlong") {
        return http.fail(context, 413, "clipTooLong");
      }
      if (result.kind === "withheld") {
        return http.fail(context, 502, "dictationUnavailable");
      }
      return http.reply(context, 200, { text: result.text });
    } finally {
      places.release(key);
    }
  };

  app.post(dictationRoute, requireSessionToken(http, dependencies), async (context) => {
    const { assistant, scope } = context.get("admission");
    if (!assistant.document.dictation) {
      return http.fail(context, 403, "dictationOff");
    }
    const replaces = context.req.query("replaces");
    const replacedID = parseUUID(replaces ?? "");
    if (replaces !== undefined && !replacedID) {
      return http.invalid(context, [{ path: "replaces", message: "replaces is the ID of a realtime dictation" }]);
    }
    const mediaType = clipMediaType(context.req.header("content-type"));
    if (!mediaType) {
      return http.fail(context, 415, "unsupportedMediaType");
    }
    if (declaredTooLarge(context.req.header("content-length"), maxClipBytes)) {
      return http.fail(context, 413, "clipTooLong");
    }
    if (assistant.document.access !== "noBackend") {
      return transcribeClip(context, mediaType, replacedID);
    }
    const inFlight = clipsInFlight.get(scope.assistantID) ?? 0;
    if (inFlight >= maxPublicClipsInFlight) {
      return busy(context, publicClipsInFlightRetrySeconds);
    }
    const wait = takePublicClip(scope.organizationID, scope.assistantID);
    if (wait !== undefined) {
      return busy(context, wait);
    }
    clipsInFlight.set(scope.assistantID, inFlight + 1);
    try {
      return await transcribeClip(context, mediaType, replacedID);
    } finally {
      leaveFlight(scope.assistantID);
    }
  });
}
