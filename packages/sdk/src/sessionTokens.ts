import { sessionTokenSchema } from "@usewisp/embed-protocol/sessionToken";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";

export type GetSessionToken = () => Promise<SessionToken>;

export type Renewal = "timer" | "whenUsed";

export type TokenResult = string | { cause: unknown } | undefined;

export interface TokenKeeper {
  usable: () => Promise<TokenResult>;
  afterExpired: (rejected: string) => Promise<TokenResult>;
  generation: () => number;
  close: () => void;
}

const renewBeforeMs = 2 * 60 * 1000;
const expiryMarginMs = 10 * 1000;

/*
 * Holds the Session Token of one conversation. A token is usable until two
 * minutes before its expiry, counted from when this browser received it, so
 * the browser's clock never has to agree with the service's. A timer renews
 * it then; every request also checks first, because browsers delay timers in
 * background tabs. Concurrent callers share one call to getSessionToken, and
 * a tokenExpired answer only drops the token if it is still the current one.
 * Each token received counts one more generation, so a channel verified
 * before it is not used after it. A failed renewal counts none: it keeps the
 * current token until ten seconds before its expiry, so a refused mint does
 * not end the reads and the cleanup a token still allows, and after that
 * gives its callers the cause: what getSessionToken threw, the schema error
 * of what it returned, or an error for a token that expires too soon. Once closed it
 * asks for no token at all and gives undefined. With the renewal whenUsed
 * there is no timer: a token is fetched only when a request needs one.
 */
export function createTokenKeeper(getSessionToken: GetSessionToken, renewal: Renewal = "timer"): TokenKeeper {
  let current: { token: string; renewAt: number; expiresAt: number } | undefined;
  let pending: Promise<TokenResult> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let generation = 0;

  const renew = async (): Promise<TokenResult> => {
    try {
      const fresh = sessionTokenSchema.parse(await getSessionToken());
      const renewAt = Date.now() + fresh.expiresIn * 1000 - renewBeforeMs;
      if (renewAt <= Date.now()) {
        current = undefined;
        return { cause: new Error(`The Session Token expires in ${fresh.expiresIn} s, and the SDK needs more than ${renewBeforeMs / 1000} s`) };
      }
      current = { token: fresh.token, renewAt, expiresAt: Date.now() + fresh.expiresIn * 1000 - expiryMarginMs };
      generation += 1;
      clearTimeout(timer);
      if (!closed && renewal === "timer") {
        timer = setTimeout(() => void fetchToken(), renewAt - Date.now());
      }
      return fresh.token;
    } catch (error) {
      if (current && Date.now() < current.expiresAt) {
        return current.token;
      }
      current = undefined;
      return { cause: error ?? new Error("getSessionToken rejected without a value") };
    }
  };

  const fetchToken = (): Promise<TokenResult> => {
    if (closed) {
      return Promise.resolve(undefined);
    }
    pending ??= renew().finally(() => {
      pending = undefined;
    });
    return pending;
  };

  const usable = async (): Promise<TokenResult> => {
    if (current && Date.now() < current.renewAt) {
      return current.token;
    }
    return fetchToken();
  };

  return {
    usable,
    afterExpired: async (rejected) => {
      if (current?.token === rejected) {
        current = undefined;
      }
      return usable();
    },
    generation: () => generation,
    close: () => {
      closed = true;
      clearTimeout(timer);
    },
  };
}
