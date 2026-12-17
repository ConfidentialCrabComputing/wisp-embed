import type pg from "pg";
import { estimatedTokens } from "./contextWindow.js";
import { setGeneratedTitle } from "./conversations.js";
import type { StoredConversation } from "./conversations.js";
import { inTransaction, withRetries } from "./database.js";
import { streamModel } from "./modelStream.js";
import type { ModelMessage } from "./modelRequest.js";
import type { ModelCall } from "./modelStream.js";
import type { LogSink } from "./log.js";
import { capsAssistantTokens, fitsAssistantCaps, lockAdmissions } from "./turnLimits.js";
import type { TurnLimits } from "./turnLimits.js";
import { placeHold, recordInPlaceOfHold, usageAttempts, usageRetryMs, usageWindows } from "./usageLedger.js";
import type { UsageRecord, UsageScope } from "./usageLedger.js";
import { createMeter, meteredUsage } from "./usageMeter.js";

export const titlePrompt = `Name the conversation that starts with the exchange below.
Reply with the name only: 3 to 6 words, in the language of the exchange, no quotes, no trailing punctuation.`;
const titleSettlementRoute = "title settlement";
const titleTimeoutMs = 30_000;
const maxOpeningCharacters = 2_000;
const maxReplyCharacters = 400;
const maxTitleCharacters = 80;
const maxProvisionalCharacters = 60;
const titleOutputTokens = 128;
export const titleHoldSeconds = 120;

function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

function truncated(text: string, maxCharacters: number): string {
  return Array.from(text).slice(0, maxCharacters).join("");
}

export function provisionalTitle(message: string): string {
  return truncated(firstLine(message), maxProvisionalCharacters);
}

export function bareTitle(reply: string): string {
  return truncated(firstLine(reply).replace(/^[\s"'`«“”]+/u, "").replace(/[\s"'`»“”.!?…:;,]+$/u, ""), maxTitleCharacters);
}

function titleMessages(exchange: { question: string; answer: string }): ModelMessage[] {
  const opening = `User: ${truncated(exchange.question, maxOpeningCharacters)}\nAssistant: ${truncated(exchange.answer, maxOpeningCharacters)}`;
  return [
    { role: "system", content: titlePrompt },
    { role: "user", content: opening },
  ];
}

function requestTokens(messages: ModelMessage[]): number {
  return estimatedTokens(Buffer.byteLength(JSON.stringify(messages), "utf8"));
}

export function titleHoldTokens(exchange: { question: string; answer: string }): number {
  return requestTokens(titleMessages(exchange)) + titleOutputTokens;
}

/*
 * Holds the title call's estimate for a settled Turn of an Assistant that
 * caps its tokens, under the Organization's admission lock and only when it
 * fits what the caps leave; otherwise nothing is held and the answer is
 * false. A hold already taken for the Turn, by an attempt whose commit went
 * unacknowledged, answers true.
 */
export async function reserveTitle(pool: pg.Pool, scope: UsageScope, turnID: string, tokens: number, limits: TurnLimits): Promise<boolean> {
  return inTransaction(pool, async (client) => {
    if ((await client.query("SELECT 1 FROM usage_holds WHERE turn_id = $1", [turnID])).rows.length > 0) {
      return true;
    }
    await lockAdmissions(client, scope.organizationID);
    if (!fitsAssistantCaps(await usageWindows(client, scope, true), limits, tokens)) {
      return false;
    }
    await placeHold(client, scope, turnID, tokens, titleHoldSeconds);
    return true;
  });
}

/*
 * Names a Conversation after its first completed exchange, in the background:
 * a short model call through the same pinned providers, bounded in time and
 * size, under the hold its Turn left for it, or, for an Assistant that caps
 * its tokens, under a hold it takes first. No call is made, and the
 * provisional title stays, when the caps leave no room for that hold or the
 * database cannot take it. The provisional title also stays when the call
 * fails, answers nothing or answers too much, and a title already replaced
 * or a deleted Conversation is left alone. The call's usage takes the place
 * of the hold, a few times over if the database fails, before any title is
 * published.
 */
export async function titleConversation(
  pool: pg.Pool,
  scope: UsageScope,
  source: StoredConversation & { turnID: string },
  call: ModelCall,
  exchange: { question: string; answer: string },
  limits: TurnLimits,
  log: LogSink,
): Promise<void> {
  if (capsAssistantTokens(limits)) {
    const reserved = await withRetries(() => reserveTitle(pool, scope, source.turnID, titleHoldTokens(exchange), limits), usageAttempts, usageRetryMs);
    if (!reserved) {
      return;
    }
  }
  const meter = createMeter();
  const messages = titleMessages(exchange);
  let reply = "";
  let failed = false;
  try {
    for await (const delta of streamModel(call, { messages, tools: [], toolsDisabled: false, maxOutputTokens: titleOutputTokens }, AbortSignal.timeout(titleTimeoutMs), meter)) {
      reply += delta;
      if (reply.length > maxReplyCharacters) {
        failed = true;
        break;
      }
    }
  } catch {
    failed = true;
  }
  const metered = meteredUsage(meter, requestTokens(messages));
  const records: UsageRecord[] = [];
  if (metered) {
    records.push({ turnID: source.turnID, kind: "title", attempt: 0, modelID: call.model.modelID, ...metered });
  }
  const recorded = await withRetries(() => recordInPlaceOfHold(pool, scope, source.turnID, records), usageAttempts, usageRetryMs);
  if (!recorded) {
    log({ route: titleSettlementRoute, status: 500, durationMs: 0, outcome: "usageLost" });
    return;
  }
  const title = bareTitle(reply);
  if (!failed && title) {
    await setGeneratedTitle(pool, scope, source, title).catch(() => undefined);
  }
}
