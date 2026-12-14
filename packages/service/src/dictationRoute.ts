import { randomUUID } from "node:crypto";
import { clipMediaTypes, maxClipBytes, maxClipSeconds } from "@usewisp/embed-protocol/dictation";
import type { ClipMediaType } from "@usewisp/embed-protocol/dictation";
import type { Hono } from "hono";
import type pg from "pg";
import { declaredTooLarge, readBounded } from "./boundedBody.js";
import { requireSessionToken } from "./browserAccess.js";
import { clipSeconds, hasClipSignature } from "./clipDuration.js";
import { withRetries } from "./database.js";
import type { Environment, Http } from "./http.js";
import type { ProxySettings } from "./modelStream.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import { clerkOrganizationOf } from "./organizations.js";
import type { Keyring } from "./rootKey.js";
import { transcribe } from "./transcription.js";
import type { TranscriptionSettings } from "./config.js";
import { recordDictation } from "./usageLedger.js";

const dictationRoute = "/v1/assistants/:assistantID/dictations";
const recordAttempts = 3;
const recordRetryMs = 100;

function clipMediaType(header: string | undefined): ClipMediaType | undefined {
  const base = (header ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return clipMediaTypes.find((mediaType) => mediaType === base);
}

/*
 * Transcribes one dictated clip for an End User of an Assistant with
 * dictation on: refused before its body is read when dictation is off, then
 * checked for its media type, size, container signature and a duration read
 * from its timestamps, then refused when the Organization has no verified
 * Clerk link (502 when the lookup fails), all before the proxy is called.
 * One dictation runs at a time per End User of an Organization in this
 * process. Billed seconds are recorded in the ledger before any text is
 * returned; audio and text stay in this request's memory.
 */
export function registerDictationRoute(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: pg.Pool; sessionTokenKey: Buffer; keyring: Keyring; proxy: ProxySettings; transcription: TranscriptionSettings; memberAuth: MemberAuthSettings | undefined },
): void {
  const running = new Set<string>();
  app.post(dictationRoute, requireSessionToken(http, dependencies), async (context) => {
    const { assistant, scope } = context.get("admission");
    if (!assistant.document.dictation) {
      return http.fail(context, 403, "dictationOff");
    }
    const mediaType = clipMediaType(context.req.header("content-type"));
    if (!mediaType) {
      return http.fail(context, 415, "unsupportedMediaType");
    }
    if (declaredTooLarge(context.req.header("content-length"), maxClipBytes)) {
      return http.fail(context, 413, "clipTooLong");
    }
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
    const organization = await withRetries(() => clerkOrganizationOf(dependencies.pool, scope.organizationID, dependencies.memberAuth).then((clerkOrganizationID) => ({ clerkOrganizationID })), recordAttempts, recordRetryMs);
    if (!organization) {
      return http.fail(context, 502, "dictationUnavailable");
    }
    if (organization.clerkOrganizationID === undefined) {
      return http.fail(context, 403, "organizationNotLinked");
    }
    const key = `${scope.organizationID}/${scope.endUserHash.toString("hex")}`;
    if (running.has(key)) {
      return http.fail(context, 409, "dictationInProgress");
    }
    running.add(key);
    try {
      const dictationID = randomUUID();
      const result = await transcribe(dependencies.proxy, dependencies.transcription, { mediaType, bytes: new Uint8Array(bytes) }, context.req.raw.signal, organization.clerkOrganizationID);
      if (result.kind === "busy") {
        context.header("retry-after", String(result.retryAfterSeconds));
        return http.fail(context, 503, "busy");
      }
      if (result.kind === "invalidClip") {
        return http.fail(context, 400, "invalidClip");
      }
      if (result.kind === "unavailable") {
        return http.fail(context, 502, "dictationUnavailable");
      }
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
      running.delete(key);
    }
  });
}
