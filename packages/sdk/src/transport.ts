import { tokenExpired } from "@wisp-embed/protocol/sessionToken";
import { createChannel } from "./channel.js";
import { StreamBroken } from "./channelFailure.js";
import type { ChannelFailure } from "./channelFailure.js";
import type { Verification } from "./channelHandshake.js";
import { parseJSON } from "./channelService.js";
import { createTokenKeeper } from "./sessionTokens.js";
import type { GetSessionToken } from "./sessionTokens.js";

export interface TransportOptions {
  serviceURL: string;
  getSessionToken: GetSessionToken;
  verification: Verification;
  fetch?: typeof fetch;
}

export type LocalFailureReason = ChannelFailure["failure"] | "refused" | "protocolError" | "unauthenticated" | "aborted";

export type Failure = ChannelFailure | { failure: "unauthenticated" } | { failure: "aborted" };

export type Answer = Response | Failure;

export function anySignal(...signals: (AbortSignal | undefined)[]): AbortSignal {
  return AbortSignal.any(signals.filter((signal) => signal !== undefined));
}

export function isResponse(answer: Answer): answer is Response {
  return answer instanceof Response;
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
    readonly retryAt?: string,
  ) {
    super(reason);
  }
}

function errorCodeOf(text: string): string | undefined {
  const body = parseJSON(text);
  if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") {
    return body.error;
  }
  return undefined;
}

function failureKind(error: unknown): Failure {
  if (error instanceof StreamBroken) {
    return { failure: "streamBroken" };
  }
  if (error instanceof DOMException && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return { failure: "aborted" };
  }
  return { failure: "responseLost" };
}

export function failureFromError(error: unknown): RequestFailed {
  return new RequestFailed(failureKind(error).failure);
}

async function unauthorizedKind(response: Response): Promise<"tokenExpired" | "other" | Failure> {
  if (response.status !== 401) {
    return "other";
  }
  const text = await response
    .clone()
    .text()
    .catch((error: unknown) => failureKind(error));
  if (typeof text !== "string") {
    return text;
  }
  if (errorCodeOf(text) === tokenExpired) {
    return "tokenExpired";
  }
  return "other";
}

/*
 * Sends every request of one client through its encrypted channel, with its
 * current Session Token sealed inside, asking for a fresh token once when the
 * service answers tokenExpired. The caller's signal and close() end every
 * wait, the token's included, as aborted. The answer is the inner response,
 * or why there is none.
 */
export function createTransport(options: TransportOptions): Transport & { close: () => void } {
  const channel = createChannel({ serviceURL: options.serviceURL, verification: options.verification, fetch: options.fetch });
  const keeper = createTokenKeeper(options.getSessionToken);
  const closing = new AbortController();
  const attempt = async (token: string, path: string, init: Parameters<Transport["send"]>[1], signal: AbortSignal): Promise<Answer> => {
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: init.accept ?? "application/json" };
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    try {
      return await channel.request({ method: init.method, path, headers, body: init.body, signal });
    } catch {
      return { failure: "aborted" };
    }
  };
  return {
    send: async (path, init) => {
      const signal = anySignal(closing.signal, init.signal);
      const stopped = new Promise<undefined>((resolve) => signal.addEventListener("abort", () => resolve(undefined), { once: true }));
      const unlessStopped = <T>(work: Promise<T>): Promise<T | undefined> => Promise.race([work, stopped]);
      if (signal.aborted) {
        return { failure: "aborted" };
      }
      let token = await unlessStopped(keeper.usable());
      if (signal.aborted) {
        return { failure: "aborted" };
      }
      if (!token) {
        return { failure: "unauthenticated" };
      }
      let answer = await attempt(token, path, init, signal);
      if (!isResponse(answer)) {
        return answer;
      }
      let unauthorized = await unauthorizedKind(answer);
      if (unauthorized === "tokenExpired") {
        token = await unlessStopped(keeper.afterExpired(token));
        if (signal.aborted) {
          return { failure: "aborted" };
        }
        if (!token) {
          return { failure: "unauthenticated" };
        }
        answer = await attempt(token, path, init, signal);
        if (!isResponse(answer)) {
          return answer;
        }
        unauthorized = await unauthorizedKind(answer);
      }
      if (typeof unauthorized === "object") {
        return unauthorized;
      }
      return answer;
    },
    closing: closing.signal,
    close: () => {
      closing.abort();
      keeper.close();
      channel.close();
    },
  };
}

function retryTime(failure: Failure): string | undefined {
  if ("retryAt" in failure && failure.retryAt !== undefined) {
    return new Date(failure.retryAt).toISOString();
  }
  return undefined;
}

export async function failureOf(answer: Answer): Promise<RequestFailed> {
  if (!isResponse(answer)) {
    return new RequestFailed(answer.failure, undefined, undefined, retryTime(answer));
  }
  let text: string;
  try {
    text = await answer.text();
  } catch (error) {
    return failureFromError(error);
  }
  const code = errorCodeOf(text);
  if (answer.status === 401) {
    return new RequestFailed("unauthenticated", 401, code);
  }
  return new RequestFailed("refused", answer.status, code);
}

export async function expectOK(answer: Answer, status: number): Promise<Response> {
  if (isResponse(answer) && answer.status === status) {
    return answer;
  }
  throw await failureOf(answer);
}

export async function parsed<T>(response: Response, schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } }): Promise<T> {
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw failureFromError(error);
  }
  const result = schema.safeParse(parseJSON(text));
  if (!result.success) {
    throw new RequestFailed("protocolError");
  }
  return result.data;
}
