import { conversationPath, conversationsPath } from "@wisp-embed/protocol/conversation";
import { sessionTokenPath } from "@wisp-embed/protocol/sessionToken";
import { turnPath } from "@wisp-embed/protocol/turn";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { call, testDocument } from "../helpers/api.js";
import { createConversationFor, modelRequests, postTurn, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { tailBlock } from "../helpers/tools.js";
import type { ChatRequest } from "../helpers/tools.js";

const allowed = "https://app.example.com";
let stack: Stack;

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await stack.close();
});

function turnURL(assistantID: string): string {
  return `${stack.service.url}${turnPath(assistantID, stack.conversation.conversationID)}`;
}

function preflight(origin: string, method = "POST", headers = "authorization, content-type"): Promise<Response> {
  return fetch(turnURL(stack.assistant.assistantID), { method: "OPTIONS", headers: { origin, "access-control-request-method": method, "access-control-request-headers": headers } });
}

async function turnFrom(origin: string | undefined, body = JSON.stringify({ message: { text: "Hi" } })): Promise<Response> {
  const headers: Record<string, string> = {};
  if (origin !== undefined) {
    headers.origin = origin;
  }
  return postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), body, await stack.token(), headers);
}

function variableMessages(): string[] {
  return modelRequests(stack.fake).map((request) => /Prompt Variables of this conversation, as JSON: .*/.exec(tailBlock(JSON.parse(request.body) as ChatRequest))?.[0] ?? "");
}

describe("allowed origins and CORS", () => {
  it("answers an allowed exact origin's preflight and stream with CORS headers", async () => {
    const answer = await preflight(allowed);
    expect(answer.status).toBe(204);
    expect(Object.fromEntries(answer.headers)).toMatchObject({
      "access-control-allow-origin": allowed,
      "access-control-allow-methods": "POST",
      "access-control-allow-headers": "authorization, content-type",
      "access-control-max-age": "600",
      vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
    });
    expect(answer.headers.get("access-control-allow-credentials")).toBeNull();
    const streamed = await turnFrom(allowed);
    expect([streamed.status, streamed.headers.get("access-control-allow-origin"), streamed.headers.get("vary")]).toEqual([200, allowed, "Origin"]);
    await streamed.text();
  });

  it("answers preflights on the Conversation routes with their own methods", async () => {
    const ask = (path: string, method: string) =>
      fetch(`${stack.service.url}${path}`, { method: "OPTIONS", headers: { origin: allowed, "access-control-request-method": method, "access-control-request-headers": "authorization" } });
    const collection = await ask(conversationsPath(stack.assistant.assistantID), "POST");
    const item = await ask(conversationPath(stack.assistant.assistantID, stack.conversation.conversationID), "DELETE");
    const refused = await ask(conversationPath(stack.assistant.assistantID, stack.conversation.conversationID), "POST");
    expect([collection.status, item.status]).toEqual([204, 204]);
    expect([collection.headers.get("access-control-allow-methods"), item.headers.get("access-control-allow-methods")]).toEqual(["GET, POST", "GET, DELETE"]);
    expect([collection.headers.get("access-control-allow-origin"), item.headers.get("access-control-allow-origin")]).toEqual([allowed, allowed]);
    expect(refused.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("gives disallowed preflights no permissive header", async () => {
    const refused = [
      await preflight("https://evil.example"),
      await preflight("null"),
      await preflight(`${allowed}/`),
      await preflight(allowed, "PUT"),
      await preflight(allowed, "POST", "authorization, x-api-key"),
      await fetch(turnURL("00000000-0000-4000-8000-000000000000"), { method: "OPTIONS", headers: { origin: allowed, "access-control-request-method": "POST" } }),
    ];
    for (const response of refused) {
      expect([response.status, response.headers.get("access-control-allow-origin")]).toEqual([403, null]);
    }
    const management = await fetch(`${stack.service.url}/v1/assistants`, { method: "OPTIONS", headers: { origin: allowed, "access-control-request-method": "GET" } });
    expect([management.status, management.headers.get("access-control-allow-origin")]).toEqual([404, null]);
  });

  it("refuses foreign and null origins, and accepts a request without any origin", async () => {
    for (const origin of ["https://evil.example", "null", "http://app.example.com"]) {
      const response = await turnFrom(origin);
      expect([response.status, response.headers.get("access-control-allow-origin"), response.headers.get("vary"), await response.json()]).toEqual([403, null, "Origin", { error: "originNotAllowed" }]);
    }
    const scripted = await turnFrom(undefined);
    expect([scripted.status, scripted.headers.get("access-control-allow-origin"), scripted.headers.get("vary")]).toEqual([200, null, "Origin"]);
    await scripted.text();
  });

  it("lets an allowed origin read errors once its token is authentic, a tokenExpired answer included", async () => {
    const invalid = await turnFrom(allowed, "{");
    expect([invalid.status, invalid.headers.get("access-control-allow-origin")]).toEqual([400, allowed]);
    const token = await stack.token();
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 16 * 60 * 1000);
    const expired = await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), "{}", token, { origin: allowed });
    expect([expired.status, expired.headers.get("access-control-allow-origin"), await expired.json()]).toEqual([401, allowed, { error: "tokenExpired" }]);
    const foreign = await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), "{}", token, { origin: "https://evil.example" });
    expect([foreign.status, foreign.headers.get("access-control-allow-origin")]).toEqual([403, null]);
  });
});

describe("Prompt Variables", () => {
  it("cannot be sent by the browser: a Turn body carrying variables is refused", async () => {
    const response = await turnFrom(undefined, JSON.stringify({ message: { text: "Hi" }, promptVariables: { plan: "free" } }));
    expect(response.status).toBe(400);
    expect(modelRequests(stack.fake)).toEqual([]);
  });

  it("come only from the token: changed variables reach the next Turn after a renewal", async () => {
    expect(await stack.conversation.sendMessage("first")).toMatchObject({ status: "completed" });
    stack.promptVariables.plan = "enterprise";
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 14 * 60 * 1000);
    expect(await stack.conversation.sendMessage("second")).toMatchObject({ status: "completed" });
    expect(variableMessages()).toEqual(['Prompt Variables of this conversation, as JSON: {"plan":"pro"}', 'Prompt Variables of this conversation, as JSON: {"plan":"enterprise"}']);
    const sent = stack.sdkRequests.filter((request) => request.url.endsWith("/turns"));
    expect(sent.map((request) => request.body)).toEqual([JSON.stringify({ message: { text: "first" } }), JSON.stringify({ message: { text: "second" } })]);
  });

  it("resolves an omitted variable named like an Object property to an empty value", async () => {
    const prompt = { template: "You help {{constructor}} with {{toString}}.", variables: ["constructor", "toString"] };
    await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ prompt }) });
    const { client, conversation } = await createConversationFor(stack.service.url, stack.key, stack.assistant.assistantID);
    expect(await conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
    client.close();
    expect(variableMessages()).toEqual(['Prompt Variables of this conversation, as JSON: {"constructor":"","toString":""}']);
  });

  it("resolves a declared variable the token omits to an empty value, and ignores one no longer declared", async () => {
    const { client, conversation } = await createConversationFor(stack.service.url, stack.key, stack.assistant.assistantID);
    expect(await conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
    expect(await stack.conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
    const prompt = { template: "You help {{name}}.", variables: ["name"] };
    await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ prompt }) });
    expect(await stack.conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
    client.close();
    expect(variableMessages()).toEqual([
      'Prompt Variables of this conversation, as JSON: {"plan":""}',
      'Prompt Variables of this conversation, as JSON: {"plan":"pro"}',
      'Prompt Variables of this conversation, as JSON: {"name":""}',
    ]);
  });
});

describe("the largest valid token", () => {
  it("passes through the real HTTP server beside ordinary browser headers, beyond Node's default 16 KB", async () => {
    const mint = await call<{ token: string }>(stack.service.url, "POST", sessionTokenPath(stack.assistant.assistantID), {
      key: stack.key,
      body: { endUserID: "\u0001".repeat(256), promptVariables: { plan: "\u0001".repeat(1363) } },
    });
    expect(mint.status).toBe(201);
    expect(mint.body.token.length).toBeGreaterThan(13_000);
    const browserHeaders = {
      origin: allowed,
      "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36",
      "accept-language": "fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7",
      referer: `${allowed}/dashboard/payments?view=all`,
      cookie: `session=${"c".repeat(3000)}`,
    };
    expect(mint.body.token.length + JSON.stringify(browserHeaders).length).toBeGreaterThan(16 * 1024);
    const opened = await fetch(`${stack.service.url}${conversationsPath(stack.assistant.assistantID)}`, { method: "POST", headers: { authorization: `Bearer ${mint.body.token}`, ...browserHeaders } });
    const { conversationID } = (await opened.json()) as { conversationID: string };
    const response = await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, conversationID), JSON.stringify({ message: { text: "Hi" } }), mint.body.token, browserHeaders);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("turn.completed");
  });
});
