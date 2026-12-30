import { maxContextualUpdatesJSONBytes } from "@usewisp/embed-protocol/contextualUpdate";
import { boundedToolOutcome, maxRoundResultBytes, resultBytesPerCall } from "@usewisp/embed-protocol/toolResult";
import { legacyCallsPerRound, maxCallsPerRound, maxCallsPerRoundHeader, turnRequestSchema } from "@usewisp/embed-protocol/turn";
import type { TurnRequest } from "@usewisp/embed-protocol/turn";
import type { Hono, MiddlewareHandler } from "hono";
import type pg from "pg";
import type { AssistantLimits } from "./assistantDocument.js";
import { reconcileWithdrawnModel } from "./assistants.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import { clerkOrganizationOf } from "./organizations.js";
import { requireSessionToken } from "./browserAccess.js";
import type { Admission } from "./browserAccess.js";
import type { Catalogue } from "./catalogue.js";
import { conversationExists } from "./conversations.js";
import type { StoredEntry } from "./conversations.js";
import type { UsageScope } from "./usageLedger.js";
import { parseUUID } from "./fieldSchemas.js";
import { attachmentBudgetExhausted, retryAfterSeconds } from "./attachmentUsage.js";
import type { Environment, Http } from "./http.js";
import { base64Length, checkedImages } from "./imageCheck.js";
import type { CheckedImage } from "./imageCheck.js";
import type { KnowledgePassage } from "./knowledgeCache.js";
import { referenceReserveTokens } from "./knowledgeRetrieval.js";
import type { KnowledgeRetriever } from "./knowledgeRetrieval.js";
import { maxToolRounds } from "./modelRequest.js";
import type { ProxySettings } from "./modelStream.js";
import { assembleRequest } from "./requestAssembly.js";
import type { Keyring } from "./rootKey.js";
import { withRetries } from "./database.js";
import type { LogSink, Outcome } from "./log.js";
import { provisionalTitle, titleConversation, titleHoldTokens } from "./titles.js";
import { capsAssistantTokens } from "./turnLimits.js";
import { answerWithinContext, turnEnding, turnUsage } from "./turnAnswer.js";
import type { Answer, AssembleFrom } from "./turnAnswer.js";
import { sseResponse } from "./turnEvents.js";
import type { Send } from "./turnEvents.js";
import { TurnFailure } from "./turnFailure.js";
import { disconnectGraceMs, runningKey } from "./runningTurns.js";
import type { RunningNote, RunningTurns, TurnDecision } from "./runningTurns.js";
import { acceptTurn, settleAttempts, settleRetryMs, settleTurn } from "./turnStore.js";
import { turnTimings } from "./turnTimings.js";
import { undoTurn } from "./turnUndo.js";
import { recordInPlaceOfHold, usageAttempts, usageRetryMs } from "./usageLedger.js";
import type { Acceptance, ConversationSnapshot, LinkRefusal, PreparedRequest, Settlement, TurnInput, TurnSettings } from "./turnStore.js";
import type { EntryContent } from "./entryCodec.js";

const turnRoute = "/v1/assistants/:assistantID/conversations/:conversationID/turns";
const settlementRoute = "turn settlement";
const settlementMarginSeconds = 60;
const resultFramingBytes = 2048;
const maxTurnBodyBytes = maxRoundResultBytes + maxCallsPerRound * resultFramingBytes + maxContextualUpdatesJSONBytes;
const imageFramingBytes = 64;
const knowledgeBaseUnavailable: Answer = { result: { content: { kind: "turnFailed", reason: "knowledgeBaseUnavailable" } }, usage: [] };
const deadlinePassed: Answer = { result: { content: { kind: "turnFailed", reason: "modelFailed", detail: "turnDeadline" } }, usage: [] };

/*
 * Answers how many calls one round may hold for the client that sent the
 * Turn: the integer it declares in the header, at most 64, as an SDK that runs
 * at most five handlers at once declares 64, and 16 when it declares nothing
 * or less, as an older SDK that runs every handler of a round at once.
 */
function callsPerRound(declared: string | undefined): number {
  if (declared === undefined || !/^[0-9]+$/.test(declared) || Number(declared) < legacyCallsPerRound) {
    return legacyCallsPerRound;
  }
  return Math.min(Number(declared), maxCallsPerRound);
}

function turnBodyBytes(limits: AssistantLimits): number {
  return maxTurnBodyBytes + limits.imagesPerMessage * (base64Length(limits.imageBytes) + imageFramingBytes);
}

function turnInput(request: TurnRequest, images: CheckedImage[]): TurnInput {
  const contextualUpdates = request.contextualUpdates ?? [];
  const shared = { messageID: request.messageID, contextualUpdates, createsConversation: request.createsConversation ?? false };
  if (request.toolResults) {
    const share = resultBytesPerCall(request.toolResults.results.length);
    const results = request.toolResults.results.map((result) => ({ callID: result.callID, outcome: boundedToolOutcome(result.outcome, share) }));
    return { kind: "results", roundTurnID: request.toolResults.turnID, results, cancelled: request.toolResults.cancelled === true, ...shared };
  }
  const text = request.message?.text ?? "";
  return { kind: "message", text, images, documentIDs: (request.message?.documents ?? []).map((documentID) => documentID.toLowerCase()), provisionalTitle: provisionalTitle(text), ...shared };
}

function movedStart(snapshot: ConversationSnapshot, used: number | undefined): number | undefined {
  if (used === undefined || used === snapshot.historyStart) {
    return undefined;
  }
  return used;
}

function sinceLastMessage(entries: StoredEntry[]): { question: string; toolRounds: number } {
  const since = { question: "", toolRounds: 0 };
  for (const entry of entries) {
    if (entry.content.kind === "endUserMessage") {
      since.question = entry.content.text;
      since.toolRounds = 0;
    }
    if (entry.content.kind === "toolCalls") {
      since.toolRounds += 1;
    }
  }
  return since;
}

function withDeadline(proxy: ProxySettings, deadline: number): ProxySettings {
  return {
    ...proxy,
    assertProxyAttested: () => {
      proxy.assertProxyAttested();
      if (performance.now() >= deadline) {
        throw new TurnFailure("modelFailed", "turnTimedOut");
      }
    },
  };
}

/*
 * Retrieves the passages for a Turn, giving up at its deadline even when the
 * embedder never answers: the Turn then ends at its deadline with no passage.
 */
export async function retrievedPassages(retriever: KnowledgeRetriever, admission: Admission, entries: StoredEntry[], deadline: number, cancelled: AbortSignal): Promise<KnowledgePassage[] | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<KnowledgePassage[]>((resolve) => {
    timer = setTimeout(() => resolve([]), Math.max(0, deadline - performance.now()));
    cancelled.addEventListener("abort", () => resolve([]), { once: true });
    if (cancelled.aborted) {
      resolve([]);
    }
  });
  try {
    return await Promise.race([retriever.retrieve(admission.claims.organizationID, admission.assistant.assistantID, admission.assistant.knowledgeRevision, entries, deadline), timeUp]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/*
 * An abort of the model call fails the Turn on the deadline, or as
 * unavailable when it lands while the call connects. Only such a failure is
 * the cancellation's; any other failure is the Turn's own and is kept.
 */
export function failedByAbort(failure: Extract<EntryContent, { kind: "turnFailed" }>): boolean {
  return failure.detail === "turnDeadline" || failure.reason === "modelUnavailable";
}

function cancelledOutcome(failure: Extract<EntryContent, { kind: "turnFailed" }>): EntryContent {
  const outcome: Extract<EntryContent, { kind: "turnFailed" }> = { kind: "turnFailed", reason: "cancelled" };
  if (failure.partialText) {
    outcome.partialText = failure.partialText;
  }
  return outcome;
}

function decisionOf(stored: Settlement | undefined, cancelled: boolean): TurnDecision {
  if (!stored) {
    return "failed";
  }
  if (cancelled && stored === "stored") {
    return "cancelled";
  }
  return "finished";
}

/*
 * Gives a running note whose browser left a lease of disconnectGraceMs, then
 * cancels it once the lease ran out without a recovery read renewing it. A
 * timer that finds another note, or none, on the key does nothing.
 */
function leaseAfterLeaving(runningTurns: RunningTurns, key: string, note: RunningNote): void {
  if (runningTurns.note(key)?.noteID !== note.noteID) {
    return;
  }
  note.leaseUntil = performance.now() + disconnectGraceMs;
  const check = () =>
    void runningTurns.exclusive(key, async () => {
      if (runningTurns.note(key)?.noteID !== note.noteID) {
        return;
      }
      const left = (note.leaseUntil ?? 0) - performance.now();
      if (left <= 0) {
        note.cancel.abort();
        return;
      }
      setTimeout(check, left).unref();
    });
  setTimeout(check, disconnectGraceMs).unref();
}

const refusals = { notFound: [404, "conversationNotFound"], busy: [409, "turnInProgress"], toolResultsRequired: [409, "toolResultsRequired"], toolResultsMismatch: [409, "toolResultsMismatch"], documentNotFound: [404, "documentNotFound"], forbidden: [409, "turnCancelled"], exceedsAssistantBudget: [409, "turnExceedsAssistantBudget"], attachmentExceedsAssistantBudget: [409, "attachmentExceedsAssistantBudget"], organizationNotLinked: [403, "organizationNotLinked"], organizationUnavailable: [503, "organizationUnavailable"] } as const;

function storedOpening(input: TurnInput, acceptance: Acceptance): boolean {
  if (acceptance.state === "accepted") {
    return true;
  }
  return input.kind === "results" && acceptance.state !== "notFound" && acceptance.state !== "toolResultsRequired" && acceptance.state !== "toolResultsMismatch";
}

type Admitted = Exclude<Acceptance, { state: "accepted" }> | (Extract<Acceptance, { state: "accepted" }> & { note: RunningNote }) | { state: "forbidden" };

/*
 * Admits a Turn under its Conversation's running lock. A Conversation that
 * already runs a Turn refuses it as busy, unless the Conversation is missing
 * and the Turn could not create it, which is not found. A message Turn
 * whose id was cancelled before it arrived is forbidden; a results Turn
 * with such an id closes its round as cancelled, so its results are kept.
 * A results Turn then checks the Organization's link under the lock, so a
 * reader cannot close its round while it waits on that check, and carries
 * a refusal into its acceptance. Otherwise the Turn is
 * noted running before anything is stored, then accepted; any refusal or
 * failure of the acceptance drops that note, and only that one. A Turn that
 * stores its opening, or whose acceptance failed and may have stored it,
 * ends what a Stop knew of an earlier undone Turn with the same message id.
 */
async function admit(runningTurns: RunningTurns, pool: pg.Pool, scope: UsageScope, conversationID: string, sent: TurnInput, linkRefusalNow: () => Promise<LinkRefusal | undefined>, settings: (note: RunningNote, linkRefusal: LinkRefusal | undefined) => TurnSettings): Promise<Admitted> {
  const key = runningKey(scope, conversationID);
  const creates = sent.createsConversation && sent.kind === "message";
  return runningTurns.exclusive(key, async (): Promise<Admitted> => {
    let input = sent;
    if (runningTurns.forbidden(key, input.messageID)) {
      if (input.kind === "message") {
        return { state: "forbidden" };
      }
      input = { ...input, cancelled: true };
    }
    if (runningTurns.note(key)) {
      if (!creates && !(await conversationExists(pool, scope, conversationID))) {
        return { state: "notFound" };
      }
      return { state: "busy" };
    }
    let linkRefusal: LinkRefusal | undefined;
    if (input.kind === "results") {
      linkRefusal = await linkRefusalNow();
    }
    let documentIDs: string[] = [];
    if (input.kind === "message") {
      documentIDs = input.documentIDs;
    }
    const note = runningTurns.reserve(key, scope, { messageID: input.messageID, creates, documentIDs });
    try {
      const acceptance = await acceptTurn(pool, scope, conversationID, input, settings(note, linkRefusal));
      if (storedOpening(input, acceptance)) {
        runningTurns.forgetUndone(key, input.messageID);
      }
      if (acceptance.state === "accepted") {
        return { ...acceptance, note };
      }
      runningTurns.drop(key, note.noteID);
      return acceptance;
    } catch (error) {
      runningTurns.forgetUndone(key, input.messageID);
      runningTurns.drop(key, note.noteID);
      throw error;
    }
  });
}

export function registerTurnRoute(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: pg.Pool; sessionTokenKey: Buffer; keyring: Keyring; catalogue: Catalogue; proxy: ProxySettings; turnMaxMs: number; knowledgeRetriever: KnowledgeRetriever; runningTurns: RunningTurns; memberAuth: MemberAuthSettings | undefined; log: LogSink },
): void {
  const { pool, catalogue, runningTurns } = dependencies;
  const holdSeconds = Math.ceil(dependencies.turnMaxMs / 1000) + settlementMarginSeconds;
  const limitBody: MiddlewareHandler<Environment> = (context, next) => http.limitBody(turnBodyBytes(context.get("admission").assistant.document.limits))(context, next);
  app.post(turnRoute, requireSessionToken(http, dependencies), limitBody, async (context) => {
    const admission = context.get("admission");
    const { scope } = admission;
    if ((context.req.header("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
      return http.fail(context, 415, "unsupportedMediaType");
    }
    const request = await http.readBody(context, turnRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    const conversationID = parseUUID(context.req.param("conversationID"));
    if (!conversationID) {
      return http.fail(context, 404, "conversationNotFound");
    }
    let clerkOrganizationID: string | undefined;
    const linkRefusalNow = async (): Promise<LinkRefusal | undefined> => {
      const clerk = await withRetries(() => clerkOrganizationOf(pool, scope.organizationID, dependencies.memberAuth).then((found) => ({ found })), settleAttempts, settleRetryMs);
      if (clerk === undefined) {
        return "organizationUnavailable";
      }
      clerkOrganizationID = clerk.found;
      if (clerkOrganizationID === undefined) {
        return "organizationNotLinked";
      }
      return undefined;
    };
    if (!request.toolResults) {
      const linkRefusal = await linkRefusalNow();
      if (linkRefusal !== undefined) {
        const [status, outcome] = refusals[linkRefusal];
        return http.fail(context, status, outcome);
      }
    }
    const document = admission.assistant.document;
    let model = catalogue.find(document.model);
    if (!model) {
      await reconcileWithdrawnModel(pool, dependencies.keyring, catalogue, admission.assistant.assistantID);
      model = catalogue.defaultModel;
    }
    if (!model) {
      model = catalogue.unlisted(document.model);
    }
    const checked = checkedImages(request.message?.images ?? [], document.limits, model.images);
    if ("issues" in checked) {
      return http.invalid(context, checked.issues);
    }
    const imageBytes = checked.images.reduce((total, image) => total + image.bytes.length, 0);
    if (document.limits.attachmentBytesPerDay !== undefined && imageBytes > document.limits.attachmentBytesPerDay) {
      return http.fail(context, 409, "attachmentExceedsAssistantBudget");
    }
    const documentCount = request.message?.documents?.length ?? 0;
    if (documentCount > document.limits.documentsPerMessage) {
      return http.invalid(context, [{ path: "message.documents", message: `A message carries at most ${document.limits.documentsPerMessage} documents` }]);
    }
    const budget = { contextTokens: model.contextTokens, outputTokens: model.outputTokens };
    const now = new Date();
    const assembleWith =
      (snapshot: ConversationSnapshot, passages: KnowledgePassage[]): AssembleFrom =>
      (historyStart, passageCount, documentScale) =>
        assembleRequest({ ...snapshot, historyStart }, document, admission.claims.promptVariables, now, budget, passages.slice(0, passageCount), documentScale);
    let referenceReserve = 0;
    if (admission.assistant.knowledgeRevision > 0) {
      referenceReserve = referenceReserveTokens;
    }
    const prepare = (snapshot: ConversationSnapshot): PreparedRequest => {
      const assembled = assembleWith(snapshot, [])(snapshot.historyStart, 0, 1);
      let holdTokens = 0;
      if (assembled) {
        holdTokens = Math.min(assembled.estimatedTokens + referenceReserve, budget.contextTokens - budget.outputTokens) + budget.outputTokens;
      }
      return { assembled, holdTokens };
    };
    const key = runningKey(scope, conversationID);
    const settings = (note: RunningNote, linkRefusal: LinkRefusal | undefined): TurnSettings => ({
      limits: document.limits,
      holdSeconds,
      liveTurns: () => runningTurns.runningBefore(note),
      admit: (turnID) => {
        note.admittedTurnID = turnID;
      },
      readsImages: model.images,
      prepare,
      linkRefusal,
    });
    const accepted = await admit(runningTurns, pool, scope, conversationID, turnInput(request, checked.images), linkRefusalNow, settings);
    if (accepted.state === "limit") {
      return sseResponse(async (send) => send({ kind: "turn.limit", scope: accepted.scope, retryAt: accepted.retryAt }));
    }
    if (accepted.state === "attachmentBudgetExhausted") {
      context.header("retry-after", retryAfterSeconds(accepted.retryAt));
      return http.reply(context, 429, { error: attachmentBudgetExhausted, retryAt: accepted.retryAt });
    }
    if (accepted.state === "cancelled") {
      const { turnID } = accepted;
      return sseResponse(async (send) => {
        send({ kind: "turn.started", turnID });
        send({ kind: "turn.failed", failure: { reason: "cancelled" } });
      });
    }
    if (accepted.state !== "accepted") {
      const [status, outcome] = refusals[accepted.state];
      return http.fail(context, status, outcome);
    }
    const { entries, note } = accepted;
    const conversation = { conversationID, conversationKey: accepted.conversationKey };
    const turn = { turnID: accepted.turnID, messageID: note.messageID };
    const drop = () => runningTurns.exclusive(key, async () => runningTurns.drop(key, note.noteID));
    const cancelled = note.cancel.signal;
    const produce = async (send: Send): Promise<void> => {
      const start = () => {
        if (!note.opened) {
          note.opened = true;
          send({ kind: "turn.started", turnID: accepted.turnID });
        }
      };
      const sendStarted: Send = (event) => {
        start();
        send(event);
      };
      const call = { proxy: dependencies.proxy, model, assistantID: admission.assistant.assistantID, clerkOrganizationID };
      const remainingMs = Math.max(0, Math.floor(dependencies.turnMaxMs - (performance.now() - note.reservedAt)));
      const turnDeadline = new AbortController();
      const deadlineTimer = setTimeout(() => turnDeadline.abort(), remainingMs);
      const signal = AbortSignal.any([turnDeadline.signal, cancelled]);
      const deadline = performance.now() + remainingMs;
      const since = sinceLastMessage(entries);
      const modelRequest = { tools: document.clientTools, toolsDisabled: since.toolRounds >= maxToolRounds, maxOutputTokens: budget.outputTokens, callsPerRound: callsPerRound(context.req.header(maxCallsPerRoundHeader)) };
      const firstExchange = !entries.some((entry) => entry.content.kind === "assistantMessage");
      let passages: KnowledgePassage[] | undefined = [];
      if (accepted.prepared.assembled) {
        passages = await retrievedPassages(dependencies.knowledgeRetriever, admission, entries, deadline, cancelled);
      }
      let answer = knowledgeBaseUnavailable;
      if (passages && (signal.aborted || performance.now() >= deadline)) {
        answer = deadlinePassed;
      } else if (passages) {
        const assembleFrom = assembleWith(accepted, passages);
        const turnCall = { ...call, proxy: withDeadline(call.proxy, deadline), onOpened: start };
        answer = await answerWithinContext(turnCall, assembleFrom(accepted.historyStart, passages.length, 1), assembleFrom, modelRequest, sendStarted, signal);
      }
      clearTimeout(deadlineTimer);
      const { historyStart } = answer;
      let result = answer.result;
      const stoppedByCancel = cancelled.aborted && result.content.kind === "turnFailed" && failedByAbort(result.content);
      const charged = turnUsage(answer, stoppedByCancel, accepted.prepared.assembled, document.access === "noBackend");
      const usage = charged.map((metered) => ({ turnID: accepted.turnID, kind: "turn" as const, modelID: model.modelID, ...metered }));
      const settlementLost = async () => {
        const recorded = await withRetries(() => recordInPlaceOfHold(pool, scope, accepted.turnID, usage), usageAttempts, usageRetryMs);
        let outcome: Outcome = "usageLost";
        if (recorded) {
          outcome = "settlementFailed";
        }
        dependencies.log({ route: settlementRoute, status: 500, durationMs: Math.round(performance.now() - note.reservedAt), outcome });
      };
      const { billingRefusal } = answer.result;
      if (billingRefusal) {
        const undone = await runningTurns.exclusive(key, async () => {
          const deletions: string[] = [];
          const undo = () => undoTurn(pool, scope, conversation, accepted.opening, billingRefusal.resetsAt, deletions);
          const reverted = await withRetries(undo, settleAttempts, settleRetryMs);
          if (reverted) {
            note.decide("finished");
            runningTurns.undone(key, note.messageID);
          }
          runningTurns.drop(key, note.noteID);
          return reverted;
        });
        if (!undone) {
          await settlementLost();
          return;
        }
        if (undone.kind === "deleted") {
          start();
          send({ kind: "turn.failed", failure: { reason: "conversationDeleted" } });
          return;
        }
        send({ kind: "turn.limit", scope: "organizationMonth", retryAt: undone.retryAt });
        return;
      }
      start();
      const exchange = { question: since.question, answer: "" };
      let titled = false;
      let titleHold: number | undefined;
      const settlement = await runningTurns.exclusive(key, async () => {
        if (stoppedByCancel && result.content.kind === "turnFailed") {
          result = { content: cancelledOutcome(result.content) };
        }
        if (firstExchange && result.content.kind === "assistantMessage") {
          exchange.answer = result.content.text;
          titled = true;
          if (!capsAssistantTokens(document.limits)) {
            titleHold = titleHoldTokens(exchange);
          }
        }
        const settle = () => settleTurn(pool, scope, conversation, turn, { outcome: result.content, usage, movedStart: movedStart(accepted, historyStart), titleHold });
        const stored = await withRetries(settle, settleAttempts, settleRetryMs);
        note.decide(decisionOf(stored, result.content.kind === "turnFailed" && result.content.reason === "cancelled"));
        runningTurns.drop(key, note.noteID);
        return stored;
      });
      if (!settlement) {
        await settlementLost();
        return;
      }
      for (const event of turnEnding(settlement, result, turnTimings(answer.answered, note.reservedAt))) {
        send(event);
      }
      if (settlement === "stored" && titled) {
        void titleConversation(pool, scope, { ...conversation, turnID: accepted.turnID }, call, exchange, document.limits, dependencies.log);
      }
    };
    const browserLeft = () => {
      if (document.cancelOnDisconnect) {
        void runningTurns.exclusive(key, async () => leaseAfterLeaving(runningTurns, key, note));
      }
    };
    return sseResponse(async (send) => {
      try {
        await produce(send);
      } finally {
        await drop();
      }
    }, browserLeft);
  });
}
