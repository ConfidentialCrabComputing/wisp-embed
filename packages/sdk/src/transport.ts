import { answerStatus, createStatusFeed } from "./clientStatus.js";
import type { ClientStatus, StatusFeed } from "./clientStatus.js";
import { retryAtFrom } from "@usewisp/embed-protocol/channelRetryAfter";
import { handshakeWaitMs } from "@usewisp/embed-protocol/channelConstants";
import { createChannel } from "./channel.js";
import { StreamBroken } from "./channelFailure.js";
import type { Channel, ChannelRequest, ChannelStatus } from "./channel.js";
import type { ChannelFailure } from "./channelFailure.js";
import { parseJSON } from "./channelService.js";
import { createTokenKeeper } from "./sessionTokens.js";
import type { GetSessionToken, TokenKeeper, TokenResult } from "./sessionTokens.js";
import { createBrowserKeyAccess } from "./browserKeyAccess.js";
import type { BrowserKeyStore } from "./browserKeyStore.js";
import type { BrowserKeyAccess } from "./browserKeyAccess.js";
import { sessionTokenSchema, tokenExpired } from "@usewisp/embed-protocol/sessionToken";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";

const loneSurrogate = /\p{Cs}/u;

export interface TransportOptions {
  serviceURL: string;
  assistantID?: string;
  getSessionToken?: GetSessionToken;
  browserKey?: true;
  browserKeyStore?: BrowserKeyStore;
  browserKeyScope?: string;
  onBrowserKeyStorageUnavailable?: () => void;
  verification?: "off";
  fetch?: typeof fetch;
}

export type LocalFailureReason = ChannelFailure["failure"] | "refused" | "protocolError" | "unauthenticated" | "aborted" | "interrupted";

export type Failure = ChannelFailure | { failure: "unauthenticated"; cause?: unknown } | { failure: "aborted" };

export type Answer = Response | Failure;

class MintFailed extends Error {
  readonly arrivedAt = Date.now();

  constructor(
    readonly answer: Response | ChannelFailure,
    readonly failed?: RequestFailed,
  ) {
    super("The Browser Key's Session Token was not minted");
  }
}

function observedAnswer(answer: Answer): { answer: Answer; arrivedAt: number } {
  if (!isResponse(answer) && answer.failure === "unauthenticated" && answer.cause instanceof MintFailed && !(isResponse(answer.cause.answer) && answer.cause.answer.ok)) {
    return { answer: answer.cause.answer, arrivedAt: answer.cause.arrivedAt };
  }
  return { answer, arrivedAt: Date.now() };
}

export function anySignal(...signals: (AbortSignal | undefined)[]): AbortSignal {
  return AbortSignal.any(signals.filter((signal) => signal !== undefined));
}

export function isResponse(answer: Answer): answer is Response {
  return answer instanceof Response;
}

export interface SendInit {
  method: string;
  body?: string | Blob | Uint8Array;
  contentType?: string;
  accept?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  resendAfterRenewal?: false;
  observeStatus?: false;
  onSent?: () => void;
  cleanup?: true;
}

export interface Transport {
  send: (path: string, init: SendInit) => Promise<Answer>;
  closing: AbortSignal;
  status: () => ChannelStatus;
  statusFeed: StatusFeed;
}

const cleanupWaitMs = 2_000;

export class RequestFailed extends Error {
  constructor(
    readonly reason: LocalFailureReason,
    readonly httpStatus?: number,
    readonly code?: string,
    readonly retryAt?: string,
    cause?: unknown,
  ) {
    super(reason, errorOptions(cause));
  }
}

function errorOptions(cause: unknown): ErrorOptions | undefined {
  if (cause === undefined) {
    return undefined;
  }
  return { cause };
}

function errorCodeOf(text: string): string | undefined {
  const body = parseJSON(text);
  if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") {
    return body.error;
  }
  return undefined;
}

function statedRetryAt(text: string): string | undefined {
  const body = parseJSON(text);
  if (typeof body !== "object" || body === null || !("retryAt" in body) || typeof body.retryAt !== "string") {
    return undefined;
  }
  const time = Date.parse(body.retryAt);
  if (Number.isNaN(time)) {
    return undefined;
  }
  return new Date(time).toISOString();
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
 * service answers tokenExpired and sending the request again with it, unless
 * the caller resends nothing after a renewal: it then gets that answer once
 * the fresh token is in hand. The caller's signal and close() end every
 * wait, the token's included, as aborted, except for a cleanup request:
 * close() gives the cleanup requests under way 2 seconds to finish, a token
 * renewal included, before it closes the channel. A channel is never used
 * after a newer token arrived. Once a verification failed nothing more
 * leaves, not even a renewal. The answer is the inner response, or why
 * there is none. With a Browser Key in place of getSessionToken, the token
 * is minted through the channel and every request proves the key for the
 * channel it goes on, so a new token does not need a new channel. With
 * getSessionToken and browserKey, the backend's token is used and every
 * request also proves the stored Browser Key, which a browserKey Assistant
 * needs to find the Conversations that key created.
 */
export function createTransport(options: TransportOptions): Transport & { close: () => void } {
  const closing = new AbortController();
  let keeper: TokenKeeper;
  let bindRequest: ChannelRequest["bind"];
  if (options.browserKeyScope !== undefined && typeof options.browserKeyScope !== "string") {
    throw new TypeError("browserKeyScope must be a string");
  }
  if (options.browserKey !== undefined && options.browserKey !== true) {
    throw new TypeError("browserKey is true or absent");
  }
  if (options.browserKey && !options.getSessionToken) {
    throw new TypeError("browserKey adds a Browser Key to getSessionToken; a client without getSessionToken already uses one");
  }
  if (options.getSessionToken && !options.browserKey && options.browserKeyScope !== undefined) {
    throw new TypeError("browserKeyScope selects a Browser Key, which a client with getSessionToken uses only with browserKey");
  }
  if (options.browserKeyScope === "" || loneSurrogate.test(options.browserKeyScope ?? "")) {
    throw new RangeError("browserKeyScope must be a non-empty, well-formed string");
  }
  if (options.getSessionToken) {
    keeper = createTokenKeeper(options.getSessionToken);
    if (options.browserKey) {
      if (options.assistantID === undefined) {
        throw new TypeError("browserKey needs the assistantID");
      }
      bindRequest = createBrowserKeyAccess(options.serviceURL, options.assistantID, options.browserKeyStore, options.onBrowserKeyStorageUnavailable, options.browserKeyScope).bind("request");
    }
  } else if (options.assistantID !== undefined) {
    const browserKey = createBrowserKeyAccess(options.serviceURL, options.assistantID, options.browserKeyStore, options.onBrowserKeyStorageUnavailable, options.browserKeyScope);
    keeper = createTokenKeeper(untilRetry(() => mintBrowserToken(channel, browserKey, cleanupClosing.signal)), "whenUsed");
    bindRequest = browserKey.bind("request");
  } else {
    throw new TypeError("createTransport needs getSessionToken, or an assistantID for a Browser Key");
  }
  let generation = keeper.generation;
  if (!options.getSessionToken) {
    generation = () => 0;
  }
  const statusFeed = createStatusFeed();
  const attestationFailed = () => {
    keeper.close();
    statusFeed.observe(statusFeed.begin(), { state: "attestationFailed" });
  };
  const channel = createChannel({ serviceURL: options.serviceURL, verification: options.verification, fetch: options.fetch, generation, onAttestationFailed: attestationFailed });
  const cleanupClosing = new AbortController();
  const cleanups = new Set<Promise<Answer>>();
  const failedForGood = () => channel.status() === "attestationFailed";
  const closeChannel = () => {
    cleanupClosing.abort();
    keeper.close();
    channel.close();
  };
  const attempt = async (token: string, path: string, init: Parameters<Transport["send"]>[1], body: Uint8Array | string | undefined, signal: AbortSignal): Promise<Answer> => {
    const headers: Record<string, string> = { ...init.headers, authorization: `Bearer ${token}`, accept: init.accept ?? "application/json" };
    if (body !== undefined) {
      headers["content-type"] = init.contentType ?? "application/json";
    }
    try {
      return await channel.request({ method: init.method, path, headers, body, signal, onSent: init.onSent, bind: bindRequest });
    } catch {
      return { failure: "aborted" };
    }
  };
  const unobserved: Omit<Transport, "statusFeed"> & { close: () => void } = {
    send: async (path, init) => {
      let closedBy = closing.signal;
      if (init.cleanup) {
        closedBy = cleanupClosing.signal;
      }
      const signal = anySignal(closedBy, init.signal);
      const stopped = new Promise<undefined>((resolve) => signal.addEventListener("abort", () => resolve(undefined), { once: true }));
      const unlessStopped = <T>(work: Promise<T>): Promise<T | undefined> => Promise.race([work, stopped]);
      if (signal.aborted) {
        return { failure: "aborted" };
      }
      if (failedForGood()) {
        return { failure: "attestationFailed" };
      }
      let body: Uint8Array | string | undefined;
      if (init.body instanceof Blob) {
        body = new Uint8Array(await init.body.arrayBuffer());
      } else {
        body = init.body;
      }
      let token = await unlessStopped(keeper.usable());
      if (signal.aborted) {
        return { failure: "aborted" };
      }
      if (failedForGood()) {
        return { failure: "attestationFailed" };
      }
      if (typeof token !== "string") {
        return withoutToken(token);
      }
      let answer = await attempt(token, path, init, body, signal);
      if (!isResponse(answer)) {
        return answer;
      }
      let unauthorized = await unauthorizedKind(answer);
      if (unauthorized === "tokenExpired" && init.resendAfterRenewal === false) {
        await unlessStopped(keeper.afterExpired(token));
        return answer;
      }
      if (unauthorized === "tokenExpired") {
        token = await unlessStopped(keeper.afterExpired(token));
        if (signal.aborted) {
          return { failure: "aborted" };
        }
        if (failedForGood()) {
          return { failure: "attestationFailed" };
        }
        if (typeof token !== "string") {
          return withoutToken(token);
        }
        answer = await attempt(token, path, init, body, signal);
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
    status: channel.status,
    close: () => {
      closing.abort();
      if (cleanups.size === 0) {
        closeChannel();
        return;
      }
      const giveUp = setTimeout(() => cleanupClosing.abort(), cleanupWaitMs);
      void Promise.allSettled(cleanups).then(() => {
        clearTimeout(giveUp);
        closeChannel();
      });
    },
  };
  const tracked = (init: SendInit, answer: Promise<Answer>): Promise<Answer> => {
    if (init.cleanup) {
      cleanups.add(answer);
      void answer.finally(() => cleanups.delete(answer)).catch(() => undefined);
    }
    return answer;
  };
  return {
    ...unobserved,
    send: async (path, init) => {
      if (init.observeStatus === false) {
        return tracked(init, unobserved.send(path, init));
      }
      const token = statusFeed.begin();
      const answer = await tracked(init, unobserved.send(path, init));
      if (!isResponse(answer) || !answer.ok || !answer.body) {
        const observed = observedAnswer(answer);
        statusFeed.observe(token, answerStatus(observed.answer, observed.arrivedAt));
        return answer;
      }
      return withWatchedBody(answer, (completed) => statusFeed.observe(token, completed));
    },
    statusFeed,
  };
}

/*
 * The answer of a request that got no token. A Browser Key mint the channel
 * could not carry is the request's own channel failure, so the status feed
 * sees it; one lost after it left is channelFailed, since the request itself
 * never left.
 */
function withoutToken(result: TokenResult): Failure {
  if (typeof result !== "object") {
    return { failure: "unauthenticated" };
  }
  const { cause } = result;
  if (!(cause instanceof MintFailed) || isResponse(cause.answer)) {
    return { failure: "unauthenticated", cause };
  }
  if (cause.answer.failure === "responseLost" || cause.answer.failure === "streamBroken" || cause.answer.failure === "requestRejected") {
    return { failure: "channelFailed" };
  }
  return cause.answer;
}

function causeOf(failure: Failure): unknown {
  if ("cause" in failure) {
    return failure.cause;
  }
  return undefined;
}

function retryTime(failure: Failure): string | undefined {
  if ("retryAt" in failure && failure.retryAt !== undefined) {
    return new Date(failure.retryAt).toISOString();
  }
  return undefined;
}

export async function failureOf(answer: Answer): Promise<RequestFailed> {
  if (!isResponse(answer)) {
    const cause = causeOf(answer);
    if (cause instanceof MintFailed && cause.failed) {
      return cause.failed;
    }
    return new RequestFailed(answer.failure, undefined, undefined, retryTime(answer), cause);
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
  const retryAt = retryAtFrom(answer.headers.get("retry-after"), Date.now());
  if (answer.status >= 500 && retryAt !== undefined) {
    return new RequestFailed("refused", answer.status, code, new Date(retryAt).toISOString());
  }
  if (answer.status === 429) {
    let stated = statedRetryAt(text);
    if (stated === undefined && retryAt !== undefined) {
      stated = new Date(retryAt).toISOString();
    }
    return new RequestFailed("refused", 429, code, stated);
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

/*
 * Hands back a successful answer whose status is published only once its
 * body has been read to the end: ok then, unavailable when the body breaks
 * off; a body the caller cancels publishes nothing.
 */
function withWatchedBody(answer: Response, completed: (status: ClientStatus) => void): Response {
  const reader = answer.body?.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await reader?.read();
        if (!next || next.done) {
          completed({ state: "ok" });
          controller.close();
          return;
        }
        controller.enqueue(next.value);
      } catch (error) {
        completed({ state: "unavailable" });
        controller.error(error);
      }
    },
    cancel: (reason) => reader?.cancel(reason),
  });
  return new Response(body, { status: answer.status, statusText: answer.statusText, headers: answer.headers });
}

/*
 * Answers a mint refused with a retry time by the same refusal until that
 * time, without sending a new mint, so that a busy service gets no mint from
 * this client before it asked for one. A sessionTokenRequired refusal is
 * final, since an Assistant never changes its access mode, so it is answered
 * again for the life of the client.
 */
function untilRetry(mint: () => Promise<SessionToken>): () => Promise<SessionToken> {
  let refused: MintFailed | undefined;
  return async () => {
    const retryAt = refused?.failed?.retryAt;
    if (refused?.failed?.code === "sessionTokenRequired" || (refused && retryAt !== undefined && Date.now() < Date.parse(retryAt))) {
      throw refused;
    }
    refused = undefined;
    try {
      return await mint();
    } catch (error) {
      if (error instanceof MintFailed) {
        refused = error;
      }
      throw error;
    }
  };
}

const mintWaitMs = 3 * handshakeWaitMs;

/*
 * Mints a Browser Key's Session Token through the channel, before any token
 * exists. A mint the channel rejected unread is sent once more, since
 * minting twice is harmless. Every failure is a MintFailed that keeps the
 * mint's own answer, for the status feed, and for an answer of the service
 * the failure with its status, its code and, for a 429, its retry time. A
 * mint not answered in full after mintWaitMs, which leaves room for a
 * handshake before each of its two sends, fails as channelFailed even when
 * its proof is still being made, so the next request mints again; an abort
 * of the signal still ends it as an abort.
 */
async function mintBrowserToken(channel: Channel, browserKey: BrowserKeyAccess, signal: AbortSignal): Promise<SessionToken> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), mintWaitMs);
  const expired = new Promise<never>((_resolve, reject) => deadline.signal.addEventListener("abort", () => reject(new MintFailed({ failure: "channelFailed" })), { once: true }));
  try {
    return await Promise.race([mintWithin(channel, browserKey, anySignal(signal, deadline.signal)), expired]);
  } catch (error) {
    if (deadline.signal.aborted && !signal.aborted) {
      throw new MintFailed({ failure: "channelFailed" });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function mintWithin(channel: Channel, browserKey: BrowserKeyAccess, signal: AbortSignal): Promise<SessionToken> {
  let answer = await channel.request(browserKey.mintRequest(signal));
  if (!isResponse(answer) && answer.failure === "requestRejected") {
    answer = await channel.request(browserKey.mintRequest(signal));
  }
  if (!isResponse(answer)) {
    throw new MintFailed(answer);
  }
  if (answer.status === 201) {
    const created = answer;
    return parsed(created, sessionTokenSchema).catch((error: unknown) => {
      if (error instanceof RequestFailed) {
        throw new MintFailed(created, error);
      }
      throw error;
    });
  }
  const failed = await failureOf(answer);
  let retryAt: number | undefined;
  if (answer.status === 429) {
    retryAt = retryAtFrom(answer.headers.get("retry-after"), Date.now());
  }
  if (retryAt === undefined) {
    throw new MintFailed(answer, failed);
  }
  throw new MintFailed(answer, new RequestFailed("refused", 429, failed.code, new Date(retryAt).toISOString()));
}
