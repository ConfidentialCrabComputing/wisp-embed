import { retryAtFrom } from "@usewisp/embed-protocol/channelRetryAfter";
import { streamFailureReasons } from "@usewisp/embed-protocol/turn";
import type { LimitScope } from "@usewisp/embed-protocol/turn";
import type { Answer } from "./transport.js";
import type { TurnEnd } from "./turnStream.js";

export type ClientState = "ok" | "limit" | "unavailable" | "attestationFailed";

export interface ClientStatus {
  state: ClientState;
  retryAt?: string;
  limitScope?: LimitScope;
}

export type Observer = "turn" | "request";

export interface StatusFeed {
  get: () => ClientStatus;
  subscribe: (listener: () => void) => () => void;
  begin: () => number;
  observe: (token: number, next: ClientStatus | undefined, observer?: Observer) => void;
}

const ranByService: readonly string[] = streamFailureReasons;

const unavailableFailures: readonly string[] = ["busy", "channelFailed", "requestRejected", "responseLost", "streamBroken"];

function unavailableUntil(retryAt: string | undefined): ClientStatus {
  if (retryAt === undefined) {
    return { state: "unavailable" };
  }
  return { state: "unavailable", retryAt };
}

function isoOf(milliseconds: number | undefined): ClientStatus {
  if (milliseconds === undefined) {
    return unavailableUntil(undefined);
  }
  return unavailableUntil(new Date(milliseconds).toISOString());
}

/*
 * What one answer says about the service: a success clears any passing
 * trouble, a server error or a channel that could not carry the request makes
 * it unavailable (until the retry time it gave, when it gave one), a failed
 * verification is final, and anything else (a refusal, an abort, a missing
 * token) says nothing.
 */
export function answerStatus(answer: Answer, arrivedAt: number): ClientStatus | undefined {
  if (answer instanceof Response && answer.ok) {
    return { state: "ok" };
  }
  if (answer instanceof Response && answer.status >= 500) {
    return isoOf(retryAtFrom(answer.headers.get("retry-after"), arrivedAt));
  }
  if (answer instanceof Response) {
    return undefined;
  }
  if (answer.failure === "attestationFailed") {
    return { state: "attestationFailed" };
  }
  if (!unavailableFailures.includes(answer.failure)) {
    return undefined;
  }
  if ("retryAt" in answer) {
    return isoOf(answer.retryAt);
  }
  return isoOf(undefined);
}

/*
 * What a Turn's end says about the service, whatever its recovery read:
 * the service ran it (whether it answered or failed on its own), a limit
 * refused it, or the channel could not carry it.
 */
export function turnStatus(end: TurnEnd): ClientStatus | undefined {
  if (end.status === "completed" || end.status === "toolResultsRequired" || (end.status === "failed" && ranByService.includes(end.reason))) {
    return { state: "ok" };
  }
  if (end.status === "limit") {
    return { state: "limit", retryAt: end.retryAt, limitScope: end.scope };
  }
  if (end.reason === "attestationFailed") {
    return { state: "attestationFailed" };
  }
  if (unavailableFailures.includes(end.reason) || (end.httpStatus ?? 0) >= 500) {
    return unavailableUntil(end.retryAt);
  }
  return undefined;
}

/*
 * Keeps the client's status as the latest observation published: one that
 * started before an observation already applied is dropped, so a slow old
 * Turn or request cannot undo what a newer one found, except a Turn's limit,
 * which only a newer Turn can drop. A limit is changed only by a later Turn;
 * other requests leave it as it is. A failed verification
 * replaces anything and is never replaced. The snapshot keeps its identity
 * until it changes.
 */
export function createStatusFeed(): StatusFeed {
  let current: ClientStatus = { state: "ok" };
  let issued = 0;
  let applied = 0;
  let turnApplied = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    begin: () => {
      issued += 1;
      return issued;
    },
    observe: (token, next, observer = "request") => {
      if (!next || current.state === "attestationFailed") {
        return;
      }
      const final = next.state === "attestationFailed";
      const turnLimit = observer === "turn" && next.state === "limit";
      if (!final && (token < turnApplied || (token < applied && !turnLimit))) {
        return;
      }
      applied = Math.max(applied, token);
      if (observer === "turn") {
        turnApplied = Math.max(turnApplied, token);
      }
      if (!final && current.state === "limit" && observer === "request") {
        return;
      }
      if (next.state === current.state && next.retryAt === current.retryAt && next.limitScope === current.limitScope) {
        return;
      }
      current = next;
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch (error) {
          globalThis.reportError?.(error);
        }
      }
    },
  };
}
