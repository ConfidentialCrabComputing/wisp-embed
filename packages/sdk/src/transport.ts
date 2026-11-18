import { tokenExpired } from "@wisp-embed/protocol/sessionToken";
import { createTokenKeeper } from "./sessionTokens.js";
import type { GetSessionToken } from "./sessionTokens.js";

export interface TransportOptions {
  serviceURL: string;
  getSessionToken: GetSessionToken;
  fetch?: typeof fetch;
}

export type LocalFailureReason = "requestRejected" | "connectionLost" | "protocolError" | "unauthenticated";

export type Answer = Response | "unauthenticated" | "connectionLost";

export function anySignal(...signals: (AbortSignal | undefined)[]): AbortSignal {
  return AbortSignal.any(signals.filter((signal) => signal !== undefined));
}

export function isResponse(answer: Answer): answer is Response {
  return answer !== "unauthenticated" && answer !== "connectionLost";
}

export interface Transport {
  send: (path: string, init: { method: string; body?: string; accept?: string; signal?: AbortSignal }) => Promise<Answer>;
  closing: AbortSignal;
}

export class RequestFailed extends Error {
  constructor(
    readonly reason: LocalFailureReason,
    readonly httpStatus?: number,
    readonly code?: string,
  ) {
    super(reason);
  }
}

export function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function errorCodeOf(text: string): string | undefined {
  const body = jsonOf(text);
  if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") {
    return body.error;
  }
  return undefined;
}

async function unauthorizedKind(response: Response | undefined): Promise<"tokenExpired" | "other" | "bodyLost"> {
  if (response?.status !== 401) {
    return "other";
  }
  const text = await response
    .clone()
    .text()
    .catch(() => undefined);
  if (text === undefined) {
    return "bodyLost";
  }
  if (errorCodeOf(text) === tokenExpired) {
    return "tokenExpired";
  }
  return "other";
}

/*
 * Sends every request of one client with its current Session Token, asking
 * for a fresh token once when the service answers tokenExpired. The caller's
 * signal and close() end every wait, the token's included. The answer is the
 * response, or why there is none.
 */
export function createTransport(options: TransportOptions): Transport & { close: () => void } {
  const base = options.serviceURL.replace(/\/$/, "");
  const fetcher = options.fetch ?? globalThis.fetch;
  const keeper = createTokenKeeper(options.getSessionToken);
  const closing = new AbortController();
  const attempt = async (token: string, path: string, init: Parameters<Transport["send"]>[1], signal: AbortSignal): Promise<Response | undefined> => {
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: init.accept ?? "application/json" };
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    try {
      return await fetcher(`${base}${path}`, { method: init.method, headers, body: init.body, credentials: "omit", signal });
    } catch {
      return undefined;
    }
  };
  return {
    send: async (path, init) => {
      const signal = anySignal(closing.signal, init.signal);
      const stopped = new Promise<undefined>((resolve) => signal.addEventListener("abort", () => resolve(undefined), { once: true }));
      const unlessStopped = <T>(work: Promise<T>): Promise<T | undefined> => Promise.race([work, stopped]);
      if (signal.aborted) {
        return "connectionLost";
      }
      let token = await unlessStopped(keeper.usable());
      if (signal.aborted) {
        return "connectionLost";
      }
      if (!token) {
        return "unauthenticated";
      }
      let response = await attempt(token, path, init, signal);
      let unauthorized = await unauthorizedKind(response);
      if (unauthorized === "tokenExpired") {
        token = await unlessStopped(keeper.afterExpired(token));
        if (signal.aborted) {
          return "connectionLost";
        }
        if (!token) {
          return "unauthenticated";
        }
        response = await attempt(token, path, init, signal);
        unauthorized = await unauthorizedKind(response);
      }
      if (unauthorized === "bodyLost") {
        return "connectionLost";
      }
      return response ?? "connectionLost";
    },
    closing: closing.signal,
    close: () => {
      closing.abort();
      keeper.close();
    },
  };
}

export async function failureOf(answer: Answer): Promise<RequestFailed> {
  if (!isResponse(answer)) {
    return new RequestFailed(answer);
  }
  if (answer.status === 409) {
    return new RequestFailed("requestRejected", 409, errorCodeOf(await answer.text().catch(() => "")));
  }
  await answer.body?.cancel().catch(() => undefined);
  if (answer.status === 401) {
    return new RequestFailed("unauthenticated", 401);
  }
  return new RequestFailed("requestRejected", answer.status);
}

export async function expectOK(answer: Answer, status: number): Promise<Response> {
  if (isResponse(answer) && answer.status === status) {
    return answer;
  }
  throw await failureOf(answer);
}

export async function parsed<T>(response: Response, schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } }): Promise<T> {
  const text = await response.text().catch(() => undefined);
  if (text === undefined) {
    throw new RequestFailed("connectionLost");
  }
  const result = schema.safeParse(jsonOf(text));
  if (!result.success) {
    throw new RequestFailed("protocolError");
  }
  return result.data;
}
