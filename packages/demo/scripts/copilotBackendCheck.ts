/* Self-check of the Copilot's token backend: tsx scripts/copilotBackendCheck.ts */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import type { JWTPayload } from "jose";
import type { MintOptions } from "@usewisp/embed-server/serverClient";
import {
  copilotEndUserID,
  copilotTokenPath,
  startCopilotBackend,
} from "./copilotBackend.js";
import { sessionTokenSchema } from "@usewisp/embed-protocol/sessionToken";

const origin = "http://localhost:5173";
const issuer = "https://clerk.example";
const audience = "wisp-embed-console";
const clerkOrganizationID = "org_linked";
const endUserKey = randomBytes(32);
const { publicKey, privateKey } = await generateKeyPair("RS256");
const otherKeys = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };

const minted: MintOptions[] = [];
let mintFails = false;
const backend = await startCopilotBackend(
  {
    server: {
      mintSessionToken: async (options: MintOptions) => {
        if (mintFails) {
          throw new Error("the service is down");
        }
        minted.push(options);
        return { token: "wst_session", expiresIn: 600 } as never;
      },
    },
    assistantID: "copilot",
    consoleOrigin: origin,
    issuer,
    audience,
    keys: createLocalJWKSet({ keys: [jwk] }),
    clerkOrganizationID,
    endUserKey,
  },
  0,
);
const port = (backend.address() as AddressInfo).port;
const url = `http://127.0.0.1:${port}${copilotTokenPath}`;

interface Signing {
  key?: CryptoKey;
  issuedAt?: number;
  expiresAt?: number;
  tokenAudience?: string;
}

async function memberToken(
  claims: JWTPayload = {},
  signing: Signing = {},
): Promise<string> {
  const issuedAt = signing.issuedAt ?? Math.floor(Date.now() / 1000);
  return new SignJWT({ azp: origin, o: { id: clerkOrganizationID }, ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(issuer)
    .setAudience(signing.tokenAudience ?? audience)
    .setSubject("user_1")
    .setIssuedAt(issuedAt)
    .setExpirationTime(signing.expiresAt ?? issuedAt + 60)
    .sign(signing.key ?? privateKey);
}

async function post(
  token: string | undefined,
  from = origin,
): Promise<Response> {
  const headers: Record<string, string> = { origin: from };
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  return fetch(url, { method: "POST", headers });
}

const accepted = await post(await memberToken());
assert.equal(
  accepted.status,
  200,
  "a Member of the linked Organization gets a token",
);
assert.equal(accepted.headers.get("access-control-allow-origin"), origin);
assert.equal(accepted.headers.get("content-type"), "application/json");
assert.equal(accepted.headers.get("cache-control"), "no-store");
assert.deepEqual(
  await accepted.json(),
  sessionTokenSchema.parse({ token: "wst_session", expiresIn: 600 }),
  "the Console receives the minted token as is",
);
assert.equal(minted.length, 1);
assert.equal(minted[0]?.assistantID, "copilot");
assert.equal(
  minted[0]?.endUserID,
  copilotEndUserID(endUserKey, issuer, clerkOrganizationID, "user_1"),
);
assert.equal(
  minted[0]?.endUserID.includes("user_1"),
  false,
  "the Clerk id never leaves the backend",
);

const preflight = await fetch(url, { method: "OPTIONS", headers: { origin } });
assert.equal(preflight.status, 204, "the Console's preflight passes");
assert.equal(
  (await post(await memberToken(), "https://evil.example")).status,
  403,
  "another origin is refused",
);
assert.equal((await post(undefined)).status, 401, "no token is refused");
assert.equal(
  (await post(await memberToken({ o: { id: "org_other" } }))).status,
  401,
  "another Clerk Organization is refused",
);
assert.equal(
  (await post(await memberToken({ azp: "https://evil.example" }))).status,
  401,
  "another authorized party is refused",
);
assert.equal(
  (await post(await memberToken({ act: { sub: "user_admin" } }))).status,
  401,
  "an impersonation is refused",
);
assert.equal(
  (await post(await memberToken({}, { tokenAudience: "other" }))).status,
  401,
  "another audience is refused",
);
assert.equal(
  (await post(await memberToken({}, { key: otherKeys.privateKey }))).status,
  401,
  "another signing key is refused",
);
assert.equal(
  (
    await post(
      await memberToken(
        {},
        {
          issuedAt: Math.floor(Date.now() / 1000) - 600,
          expiresAt: Math.floor(Date.now() / 1000) + 60,
        },
      ),
    )
  ).status,
  401,
  "a token older than five minutes is refused",
);
assert.equal(minted.length, 1, "no refused request mints");

mintFails = true;
assert.equal(
  (await post(await memberToken())).status,
  502,
  "a failed mint answers 502",
);
mintFails = false;
assert.equal(
  (await post(await memberToken())).status,
  200,
  "the backend keeps serving after a failed mint",
);

await assert.rejects(
  startCopilotBackend(
    {
      server: { mintSessionToken: async () => ({}) as never },
      assistantID: "a",
      consoleOrigin: origin,
      issuer,
      audience,
      keys: createLocalJWKSet({ keys: [jwk] }),
      clerkOrganizationID,
      endUserKey,
    },
    port,
  ),
  /EADDRINUSE/,
  "an occupied port rejects instead of crashing",
);
backend.close();
console.log("copilot backend: ok");
