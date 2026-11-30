import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { jwtVerify } from "jose";
import type { JWTPayload, JWTVerifyGetKey } from "jose";
import type { ServerClient } from "@usewisp/embed-server/serverClient";

export const copilotTokenPath = "/copilot/session-token";

export interface CopilotBackendOptions {
  server: Pick<ServerClient, "mintSessionToken">;
  assistantID: string;
  consoleOrigin: string;
  issuer: string;
  audience: string;
  keys: JWTVerifyGetKey;
  clerkOrganizationID: string;
  endUserKey: Buffer;
}

function refuse(response: ServerResponse, status: number): void {
  response.statusCode = status;
  response.end();
}

function allowConsole(response: ServerResponse, origin: string): void {
  response.setHeader("access-control-allow-origin", origin);
  response.setHeader("access-control-allow-methods", "POST");
  response.setHeader("access-control-allow-headers", "authorization");
  response.setHeader("vary", "origin");
}

function organizationOf(payload: JWTPayload): unknown {
  const compact = payload.o;
  if (compact && typeof compact === "object" && "id" in compact) {
    return compact.id;
  }
  return payload.org_id;
}

function claimsHold(
  payload: JWTPayload,
  options: CopilotBackendOptions,
): boolean {
  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    return false;
  }
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    return false;
  }
  if (payload.act !== undefined && payload.act !== null) {
    return false;
  }
  if (payload.azp !== options.consoleOrigin) {
    return false;
  }
  return organizationOf(payload) === options.clerkOrganizationID;
}

export function copilotEndUserID(
  key: Buffer,
  issuer: string,
  clerkOrganizationID: string,
  subject: string,
): string {
  const digest = createHmac("sha256", key)
    .update([issuer, clerkOrganizationID, subject].join("\0"))
    .digest("base64url");
  return `member-${digest}`;
}

/*
 * The Console's backend for the Copilot. It holds the API key of Wisp's own
 * Organization and mints a Session Token only for a Member of the linked
 * Clerk Organization, after the same checks the service applies to Console
 * tokens: signature, issuer, audience, issue time, age, expiry, subject, no
 * impersonation, and the Console origin. The End User id is an HMAC of the
 * issuer, the Clerk Organization and the subject, so no Clerk id leaves it.
 */
export function startCopilotBackend(
  options: CopilotBackendOptions,
  port: number,
): Promise<Server> {
  async function memberOf(
    request: IncomingMessage,
  ): Promise<string | undefined> {
    const presented = /^Bearer (.+)$/.exec(
      request.headers.authorization ?? "",
    )?.[1];
    if (!presented) {
      return undefined;
    }
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(presented, options.keys, {
        issuer: options.issuer,
        audience: options.audience,
        algorithms: ["RS256"],
        clockTolerance: 5,
        maxTokenAge: "5m",
        requiredClaims: ["iat", "exp", "sub"],
      }));
    } catch {
      return undefined;
    }
    if (!claimsHold(payload, options)) {
      return undefined;
    }
    return copilotEndUserID(
      options.endUserKey,
      options.issuer,
      options.clerkOrganizationID,
      String(payload.sub),
    );
  }

  async function answer(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    if (request.headers.origin !== options.consoleOrigin) {
      refuse(response, 403);
      return;
    }
    allowConsole(response, options.consoleOrigin);
    if (request.method === "OPTIONS") {
      refuse(response, 204);
      return;
    }
    if (request.method !== "POST" || request.url !== copilotTokenPath) {
      refuse(response, 404);
      return;
    }
    const endUserID = await memberOf(request);
    if (!endUserID) {
      refuse(response, 401);
      return;
    }
    const token = await options.server.mintSessionToken({
      assistantID: options.assistantID,
      endUserID,
    });
    response.setHeader("content-type", "application/json");
    response.setHeader("cache-control", "no-store");
    response.end(JSON.stringify(token));
  }

  const backend = createServer((request, response) => {
    answer(request, response).catch((error: unknown) => {
      process.stderr.write(`The Copilot backend failed: ${String(error)}\n`);
      refuse(response, 502);
    });
  });
  return new Promise((resolve, reject) => {
    backend.once("error", reject);
    backend.listen(port, "127.0.0.1", () => {
      backend.off("error", reject);
      resolve(backend);
    });
  });
}
