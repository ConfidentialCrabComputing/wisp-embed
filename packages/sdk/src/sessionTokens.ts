import { sessionTokenSchema } from "@usewisp/embed-protocol/sessionToken";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";

export type GetSessionToken = () => Promise<SessionToken>;

export interface TokenKeeper {
  usable: () => Promise<string | undefined>;
  afterExpired: (rejected: string) => Promise<string | undefined>;
  generation: () => number;
  close: () => void;
}

const renewBeforeMs = 2 * 60 * 1000;

/*
 * Holds the Session Token of one conversation. A token is usable until two
 * minutes before its expiry, counted from when this browser received it, so
 * the browser's clock never has to agree with the service's. A timer renews
 * it then; every request also checks first, because browsers delay timers in
 * background tabs. Concurrent callers share one call to getSessionToken, and
 * a tokenExpired answer only drops the token if it is still the current one.
 * Each token received counts one more generation, so a channel verified
 * before it is not used after it; a failed renewal counts none. Once closed
 * it asks for no token at all.
 */
export function createTokenKeeper(getSessionToken: GetSessionToken): TokenKeeper {
  let current: { token: string; renewAt: number } | undefined;
  let pending: Promise<string | undefined> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let generation = 0;

  const renew = async (): Promise<string | undefined> => {
    try {
      const fresh = sessionTokenSchema.parse(await getSessionToken());
      const renewAt = Date.now() + fresh.expiresIn * 1000 - renewBeforeMs;
      if (renewAt <= Date.now()) {
        current = undefined;
        return undefined;
      }
      current = { token: fresh.token, renewAt };
      generation += 1;
      clearTimeout(timer);
      if (!closed) {
        timer = setTimeout(() => void fetchToken(), renewAt - Date.now());
      }
      return fresh.token;
    } catch {
      current = undefined;
      return undefined;
    }
  };

  const fetchToken = (): Promise<string | undefined> => {
    if (closed) {
      return Promise.resolve(undefined);
    }
    pending ??= renew().finally(() => {
      pending = undefined;
    });
    return pending;
  };

  const usable = async (): Promise<string | undefined> => {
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
