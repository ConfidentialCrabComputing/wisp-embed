import { randomBytes, randomUUID } from "node:crypto";
import { sessionTokenPath } from "@usewisp/embed-protocol/sessionToken";
import { turnPath } from "@usewisp/embed-protocol/turn";
import { mintSessionToken, serviceFetch } from "../helpers/sealed.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sealSessionToken } from "../../src/sessionTokens.js";
import { call, createTestAssistant, createTestKey, createTestOrganization, testDocument } from "../helpers/api.js";
import { endUserID, postTurn, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

let stack: Stack;

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await stack.close();
});

function turn(token: string, assistantID = stack.assistant.assistantID): Promise<Response> {
  return postTurn(stack.service.url, turnPath(assistantID, stack.conversation.conversationID), JSON.stringify({ message: { text: "Hi" }, createsConversation: true }), token);
}

describe("minting a Session Token", () => {
  it("takes one call from the backend with an API key and returns an opaque 15-minute token", async () => {
    const before = Date.now();
    const minted = await mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID: stack.assistant.assistantID, endUserID, promptVariables: { plan: "pro" } });
    expect(minted.expiresIn).toBe(900);
    expect(Date.parse(minted.expiresAt ?? "")).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000 + 900_000);
    expect(minted.token).toMatch(/^wst_[A-Za-z0-9_-]+$/);
    expect(Buffer.from(minted.token.slice(4), "base64url").toString("latin1")).not.toContain(endUserID);
    expect((await turn(minted.token)).status).toBe(200);
  });

  it("refuses long or ill-formed End User and usage group ids, undeclared variables and variables over 8 KB", async () => {
    const mint = (body: unknown) => call(stack.service.url, "POST", sessionTokenPath(stack.assistant.assistantID), { key: stack.key, body });
    expect((await mint({ endUserID: "😀".repeat(256) })).status).toBe(201);
    expect((await mint({ endUserID: "user", usageGroupID: "😀".repeat(256) })).status).toBe(201);
    expect((await mint({ endUserID: "x".repeat(256), promptVariables: { plan: "é".repeat(4090) } })).status).toBe(201);
    const refusals = [
      await mint({ endUserID: "😀".repeat(257) }),
      await mint({ endUserID: "" }),
      await mint({ endUserID: "\uD800" }),
      await mint({ endUserID: "user\uDC00" }),
      await mint({ endUserID: "user", promptVariables: { role: "admin" } }),
      await mint({ endUserID: "user", promptVariables: { plan: "é".repeat(4091) } }),
      await mint({ endUserID: "user", promptVariables: { plan: 3 } }),
      await mint({ endUserID: "user", promptVariables: { markerVariable9a1b: 3 } }),
      await call(stack.service.url, "POST", sessionTokenPath(stack.assistant.assistantID), { key: stack.key, rawBody: '{"endUserID":"user","promptVariables":{"__proto__":"x"}}' }),
      await mint({ endUserID: "user", promptVariables: ["plan"] }),
      await mint({ promptVariables: {} }),
      await mint({ endUserID: "user", usageGroupID: "😀".repeat(257) }),
      await mint({ endUserID: "user", usageGroupID: "" }),
      await mint({ endUserID: "user", usageGroupID: "group\uD800" }),
      await mint({ endUserID: "user", usageGroupID: 7 }),
      await mint({ endUserID: "user", usageGroupID: null }),
    ];
    expect(refusals.map((response) => response.status)).toEqual([400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400]);
    expect(JSON.stringify(refusals.map((response) => response.body))).not.toContain("admin");
    expect(JSON.stringify(refusals.map((response) => response.body))).not.toContain("markerVariable9a1b");
  });

  it("lets a key mint only for Assistants it reaches", async () => {
    const other = await createTestAssistant(stack.service.url, stack.key, testDocument({ name: "dashboard-prod" }));
    const scoped = await createTestKey(stack.service.url, stack.key, { name: "scoped", assistantIDs: [stack.assistant.assistantID] });
    const foreign = await createTestOrganization(stack.service.url, "Other");
    const body = { endUserID: "user" };
    expect((await call(stack.service.url, "POST", sessionTokenPath(stack.assistant.assistantID), { key: scoped.key, body })).status).toBe(201);
    const refusals = [
      await call(stack.service.url, "POST", sessionTokenPath(other.assistantID), { key: scoped.key, body }),
      await call(stack.service.url, "POST", sessionTokenPath(stack.assistant.assistantID), { key: foreign.apiKey.key, body }),
      await call(stack.service.url, "POST", sessionTokenPath(randomUUID()), { key: stack.key, body }),
      await call(stack.service.url, "POST", sessionTokenPath("not-a-uuid"), { key: stack.key, body }),
    ];
    expect(refusals.map((response) => [response.status, response.body])).toEqual(refusals.map(() => [404, { error: "assistantNotFound" }]));
    expect((await call(stack.service.url, "POST", sessionTokenPath(stack.assistant.assistantID), { body })).status).toBe(401);
  });
});

describe("Turns with a Session Token", () => {
  it("refuses missing, forged, tampered, foreign and API-key credentials with content-free errors", async () => {
    const token = await stack.token();
    const other = await createTestAssistant(stack.service.url, stack.key, testDocument({ name: "dashboard-prod" }));
    const middle = Math.floor(token.length / 2);
    const tampered = `${token.slice(0, middle)}${["A", "B"].find((character) => character !== token[middle])}${token.slice(middle + 1)}`;
    const attempts = [
      await serviceFetch(`${stack.service.url}${turnPath(stack.assistant.assistantID, stack.conversation.conversationID)}`, { method: "POST", body: JSON.stringify({ message: { text: "Hi" } }) }),
      await turn(`wst_${"A".repeat(120)}`),
      await turn(sealSessionToken(randomBytes(32), { organizationID: stack.organization.organizationID, assistantID: stack.assistant.assistantID, endUserID, promptVariables: {} }, Math.floor(Date.now() / 1000)).token),
      await turn(tampered),
      await turn(token, other.assistantID),
      await turn(stack.key),
    ];
    for (const response of attempts) {
      const text = await response.text();
      expect([response.status, text]).toEqual([401, JSON.stringify({ error: "unauthenticated" })]);
    }
    expect(stack.fake.requests).toEqual([]);
  });

  it("answers tokenExpired for a token that expired recently and for one that expired long ago", async () => {
    const token = await stack.token();
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 16 * 60 * 1000);
    expect([(await turn(token)).status, await (await turn(token)).json()]).toEqual([401, { error: "tokenExpired" }]);
    vi.spyOn(Date, "now").mockReturnValue(now + 60 * 60 * 1000);
    expect(await (await turn(token)).json()).toEqual({ error: "tokenExpired" });
  });
});
