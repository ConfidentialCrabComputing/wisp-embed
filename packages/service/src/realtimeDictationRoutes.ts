import { chunkBytes, realtimeLanguageOf, realtimeLanguages, realtimeStartSchema, realtimeStopSchema } from "@usewisp/embed-protocol/realtimeDictation";
import type { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type pg from "pg";
import { readAssistant } from "./assistants.js";
import { readBounded } from "./boundedBody.js";
import { requireSessionToken, sessionTokenScope } from "./browserAccess.js";
import { retryAfterSeconds } from "./attachmentUsage.js";
import { withRetries } from "./database.js";
import { secondsLeft } from "./dictationUsage.js";
import { parseUUID } from "./fieldSchemas.js";
import type { AppContext, Environment, Http } from "./http.js";
import type { Outcome } from "./log.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import { clerkOrganizationOf } from "./organizations.js";
import type { RealtimeDictations } from "./realtimeDictations.js";
import type { OrganizationLink } from "./realtimeOwner.js";
import { ownerOf } from "./realtimeOwner.js";
import type { LiveCall } from "./realtimeOwner.js";
import type { Keyring } from "./rootKey.js";

const dictationPath = "/v1/assistants/:assistantID/realtime-dictations/:dictationID";
const acceptancePath = `${dictationPath}/acceptances/:acceptanceID`;
const lookupAttempts = 3;
const lookupRetryMs = 100;

const refusalStatus: Record<string, ContentfulStatusCode> = {
  dictationInProgress: 409,
  dictationEnded: 409,
  acceptanceMismatch: 409,
  invalidStop: 409,
  invalidChunk: 400,
  dictationNotFound: 404,
  dictationExpired: 410,
  originNotAllowed: 403,
  tooManyStarts: 429,
  dictationBudgetExhausted: 429,
  realtimeFull: 503,
  dictationUnavailable: 502,
  organizationNotLinked: 403,
  organizationUnavailable: 503,
};

function refuse(http: Http, context: AppContext, refusal: Outcome): Response {
  return http.fail(context, refusalStatus[refusal] ?? 400, refusal);
}

async function liveCall(http: Http, context: AppContext, dependencies: { sessionTokenKey: Buffer; keyring: Keyring }): Promise<LiveCall | Response> {
  const scope = await sessionTokenScope(http, context, dependencies);
  if (scope instanceof Response) {
    return scope;
  }
  const dictationID = parseUUID(context.req.param("dictationID") ?? "");
  const acceptanceID = parseUUID(context.req.param("acceptanceID") ?? "");
  if (!dictationID || !acceptanceID) {
    return refuse(http, context, "dictationNotFound");
  }
  return { owner: ownerOf(scope, dictationID), acceptanceID, origin: context.req.header("origin") };
}

/*
 * The routes of a realtime dictation (ADR 0005, Start and Path). The start
 * and the DELETE load the Assistant like every browser request; the chunks,
 * the stop and the event stream, five or more requests a second, are
 * admitted by their Session Token and the dictation they name. The start
 * answers once wisp-proxy has opened the provider's socket, with the same
 * acceptance for a repeated start; any refusal sends the SDK to a clip. An
 * opening checks the Organization's verified Console link before it calls
 * wisp-proxy, and a refused link ends it like a refused socket.
 */
export function registerRealtimeDictationRoutes(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: pg.Pool; sessionTokenKey: Buffer; keyring: Keyring; memberAuth: MemberAuthSettings | undefined; realtime: RealtimeDictations },
): void {
  const { realtime } = dependencies;
  app.put(dictationPath, http.limitBody(1024), requireSessionToken(http, dependencies), async (context) => {
    const { assistant, scope } = context.get("admission");
    const dictationID = parseUUID(context.req.param("dictationID"));
    if (!dictationID) {
      return http.invalid(context, [{ path: "dictationID", message: "dictationID is a UUID" }]);
    }
    if (!assistant.document.dictation) {
      return http.fail(context, 403, "dictationOff");
    }
    if (!assistant.document.realtimeDictation) {
      return http.fail(context, 403, "realtimeOff");
    }
    const body = await http.readBody(context, realtimeStartSchema);
    if (body instanceof Response) {
      return body;
    }
    const language = realtimeLanguageOf(body.language);
    if (!language || !realtimeLanguages.includes(language)) {
      return http.fail(context, 400, "languageNotRealtime");
    }
    const organizationLink = async (): Promise<OrganizationLink> => {
      const found = await withRetries(() => clerkOrganizationOf(dependencies.pool, scope.organizationID, dependencies.memberAuth).then((value) => ({ value })), lookupAttempts, lookupRetryMs);
      if (!found) {
        return { kind: "refused", refusal: "organizationUnavailable" };
      }
      if (found.value === undefined) {
        return { kind: "refused", refusal: "organizationNotLinked" };
      }
      return { kind: "linked", clerkOrganizationID: found.value };
    };
    const currentAssistant = () => readAssistant(dependencies.pool, dependencies.keyring, { organizationID: scope.organizationID, assistantIDs: null }, assistant.assistantID);
    const left = (limit: number) => secondsLeft(dependencies.pool, scope.assistantID, limit);
    const answer = await realtime.start({ scope, dictationID, language, roomBytes: body.roomBytes, assistant, currentAssistant, organizationLink, secondsLeft: left });
    if (answer.kind === "accepted") {
      return http.reply(context, 200, { acceptanceID: answer.acceptanceID });
    }
    if (answer.retryAfterSeconds !== undefined) {
      context.header("retry-after", String(answer.retryAfterSeconds));
    }
    if (answer.retryAt !== undefined) {
      context.header("retry-after", retryAfterSeconds(answer.retryAt));
      return http.reply(context, 429, { error: answer.refusal, retryAt: answer.retryAt });
    }
    return refuse(http, context, answer.refusal);
  });

  app.delete(dictationPath, requireSessionToken(http, dependencies, "admit"), (context) => {
    const dictationID = parseUUID(context.req.param("dictationID"));
    if (!dictationID) {
      return refuse(http, context, "dictationNotFound");
    }
    const { scope, assistant } = context.get("admission");
    let publicAssistantID: string | undefined;
    if (assistant.document.access === "noBackend") {
      publicAssistantID = assistant.assistantID;
    }
    const refusal = realtime.end(ownerOf(scope, dictationID), true, publicAssistantID);
    if (refusal) {
      context.header("retry-after", String(refusal.retryAfterSeconds));
      return refuse(http, context, refusal.refusal);
    }
    return http.noContent(context);
  });

  app.put(`${acceptancePath}/chunks/:index`, async (context) => {
    const call = await liveCall(http, context, dependencies);
    if (call instanceof Response) {
      return call;
    }
    const indexParam = context.req.param("index");
    const index = Number(indexParam);
    const audio = await readBounded(context.req.raw.body, chunkBytes);
    if (!/^\d+$/.test(indexParam) || !Number.isSafeInteger(index) || audio === "unreadable") {
      return refuse(http, context, "invalidChunk");
    }
    const stream = realtime.live(call);
    if (typeof stream === "string") {
      return refuse(http, context, stream);
    }
    if (audio === "tooLarge") {
      stream.fail("invalidChunk");
      return refuse(http, context, "invalidChunk");
    }
    const answer = stream.chunk(index, audio);
    if (answer === "ended") {
      return refuse(http, context, "dictationEnded");
    }
    if (answer === "invalidChunk") {
      return refuse(http, context, "invalidChunk");
    }
    return http.noContent(context);
  });

  app.put(`${acceptancePath}/stop`, http.limitBody(1024), async (context) => {
    const call = await liveCall(http, context, dependencies);
    if (call instanceof Response) {
      return call;
    }
    const body = await http.readBody(context, realtimeStopSchema);
    if (body instanceof Response) {
      return body;
    }
    const stream = realtime.live(call);
    if (typeof stream === "string") {
      return refuse(http, context, stream);
    }
    const answer = stream.stop(body.lastIndex);
    if (answer === "ended") {
      return refuse(http, context, "dictationEnded");
    }
    if (answer === "invalidStop") {
      return refuse(http, context, "invalidStop");
    }
    return http.noContent(context);
  });

  app.get(`${acceptancePath}/events`, async (context) => {
    const call = await liveCall(http, context, dependencies);
    if (call instanceof Response) {
      return call;
    }
    const after = Number(context.req.query("after") ?? "0");
    if (!Number.isSafeInteger(after) || after < 0) {
      return http.invalid(context, [{ path: "after", message: "after is the ID of the last event applied" }]);
    }
    const answer = realtime.events(call, after);
    if (typeof answer === "string") {
      return refuse(http, context, answer);
    }
    return answer;
  });
}
