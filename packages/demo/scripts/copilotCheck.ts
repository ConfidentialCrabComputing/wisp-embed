/* Self-check of the Copilot's token backend and scripted model: tsx scripts/copilotCheck.ts */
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
import { copilotResponder } from "./copilotResponder.js";
import type { ChatRequest } from "../../service/tests/helpers/tools.js";

const origin = "http://localhost:5173";
const issuer = "https://clerk.example";
const audience = "wisp-embed-console";
const clerkOrganizationID = "org_linked";
const endUserKey = randomBytes(32);
const { publicKey, privateKey } = await generateKeyPair("RS256");
const otherKeys = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };

const minted: MintOptions[] = [];
const backend = await startCopilotBackend(
  {
    server: {
      mintSessionToken: async (options: MintOptions) => {
        minted.push(options);
        return {
          token: "session",
          expiresAt: "2099-01-01T00:00:00.000Z",
        } as never;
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
  tokenAudience?: string;
}

async function memberToken(claims: JWTPayload = {}, signing: Signing = {}): Promise<string> {
  const issuedAt = signing.issuedAt ?? Math.floor(Date.now() / 1000);
  return new SignJWT({ azp: origin, o: { id: clerkOrganizationID }, ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(issuer)
    .setAudience(signing.tokenAudience ?? audience)
    .setSubject("user_1")
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + 60)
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
      await memberToken({}, { issuedAt: Math.floor(Date.now() / 1000) - 600 }),
    )
  ).status,
  401,
  "a token older than five minutes is refused",
);
assert.equal(minted.length, 1, "no refused request mints");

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

function textOf(frames: unknown): string {
  return [...JSON.stringify(frames).matchAll(/"content":"((?:[^"\\]|\\.)*)"/g)]
    .map((match) => JSON.parse(`"${match[1] ?? ""}"`) as string)
    .join("");
}

function said(text: string): ChatRequest {
  return {
    messages: [
      { role: "system", content: "copilot" },
      { role: "user", content: text },
    ],
  };
}

function answered(
  text: string,
  name: string,
  result: unknown,
  status = "ok",
): ChatRequest {
  let outcome: Record<string, unknown> = { status, result };
  if (status === "error") {
    outcome = { status, message: "refused" };
  }
  return {
    messages: [
      { role: "system", content: "copilot" },
      { role: "user", content: text },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "c1", type: "function", function: { name, arguments: "{}" } },
        ],
      },
      { role: "tool", content: JSON.stringify(outcome), tool_call_id: "c1" },
    ],
  };
}

const usage = JSON.stringify(
  copilotResponder(said("Show me this month's usage")),
);
assert.match(usage, /readUsage/);
assert.match(usage, /navigate/, "show opens the usage page too");
assert.doesNotMatch(
  JSON.stringify(copilotResponder(said("How much usage this month?"))),
  /navigate/,
);
assert.match(
  JSON.stringify(copilotResponder(said("Go to the members page"))),
  /members/,
);
const assistants = [
  { assistantID: "a-1", name: "Tallyfox in-app assistant", model: "m" },
  { assistantID: "a-2", name: "Support", model: "m" },
];
assert.match(
  JSON.stringify(
    copilotResponder(
      answered("Open the Tallyfox assistant", "listAssistants", { assistants }),
    ),
  ),
  /openAssistant.*a-1/s,
  "a partial name finds the Assistant",
);
assert.match(
  textOf(
    copilotResponder(
      answered("List my assistants", "listAssistants", {
        assistants: assistants.slice(1),
      }),
    ),
  ),
  /1 Assistant:/,
);
assert.match(
  textOf(
    copilotResponder(answered("List my API keys", "listAPIKeys", {}, "error")),
  ),
  /could not run listAPIKeys/,
);
console.log("copilot: ok");
