import { z } from "zod";

const expirySkewSeconds = 30;

const tokenResponseSchema = z.object({ id_token: z.string().min(1), refresh_token: z.string().min(1).optional() });

const claimsSchema = z.object({ exp: z.number() });

const invalidGrantSchema = z.object({ error: z.literal("invalid_grant") });

export class ProxyAuthError extends Error {}

export class ProxyAuthRefusedError extends ProxyAuthError {}

export interface ProxyAuthOptions {
  issuer: string;
  clientID: string;
  refreshToken: string;
}

export interface ProxyAuth {
  bearer: () => Promise<string>;
}

function isExpired(jwt: string): boolean {
  const payload = jwt.split(".")[1] ?? "";
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return true;
  }
  const parsed = claimsSchema.safeParse(claims);
  if (!parsed.success) {
    return true;
  }
  return Date.now() / 1000 >= parsed.data.exp - expirySkewSeconds;
}

function isInvalidGrant(payload: unknown): boolean {
  return invalidGrantSchema.safeParse(payload).success;
}

/*
 * Holds the dedicated Wisp user's tokens for wisp-proxy, refreshed lazily
 * before a call once the identity token is within 30 seconds of expiry, as
 * the Runtime's AuthService does. Clerk rotates the refresh token on every
 * grant and revokes the whole chain when an old one is reused, so the rotated
 * token lives in memory even when the new identity token is unusable,
 * concurrent callers share one grant, and an invalid_grant is final.
 */
export function createProxyAuth(options: ProxyAuthOptions): ProxyAuth {
  let refreshToken = options.refreshToken;
  let identityToken: string | null = null;
  let inFlight: Promise<string> | null = null;
  let refused = false;

  async function refresh(): Promise<string> {
    if (refused) {
      throw new ProxyAuthRefusedError("The refresh token was refused");
    }
    const body = new URLSearchParams({ grant_type: "refresh_token", client_id: options.clientID, refresh_token: refreshToken });
    let response: Response;
    try {
      response = await fetch(`${options.issuer}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ProxyAuthError("The token endpoint is unreachable");
    }
    const payload: unknown = await response.json().catch(() => undefined);
    if (isInvalidGrant(payload)) {
      refused = true;
      throw new ProxyAuthRefusedError("The refresh token was refused");
    }
    const tokens = tokenResponseSchema.safeParse(payload);
    if (!response.ok || !tokens.success) {
      throw new ProxyAuthError("The token endpoint did not issue tokens");
    }
    refreshToken = tokens.data.refresh_token ?? refreshToken;
    identityToken = tokens.data.id_token;
    if (isExpired(identityToken)) {
      throw new ProxyAuthError("The refreshed identity token is already expired");
    }
    return identityToken;
  }

  return {
    async bearer() {
      if (identityToken && !isExpired(identityToken)) {
        return `Bearer ${identityToken}`;
      }
      inFlight ??= refresh().finally(() => {
        inFlight = null;
      });
      return `Bearer ${await inFlight}`;
    },
  };
}
