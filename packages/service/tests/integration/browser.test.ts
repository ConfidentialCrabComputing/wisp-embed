import { conversationsPath } from "@wisp-embed/protocol/conversation";
import { sessionTokenPath } from "@wisp-embed/protocol/sessionToken";
import { turnPath } from "@wisp-embed/protocol/turn";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { call, testDocument } from "../helpers/api.js";
import { createConversationFor, modelRequests, postTurn, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { openChannel, postFrame, readReply, sealFrame } from "../helpers/fakeEnclave.js";
import type { SealedReply, TestChannel } from "../helpers/fakeEnclave.js";
import { serviceFetch } from "../helpers/sealed.js";
import { tailBlock } from "../helpers/tools.js";
import type { ChatRequest } from "../helpers/tools.js";

const allowed = "https://app.example.com";
let stack: Stack;
let channel: TestChannel;
let counter = 0;

beforeEach(async () => {
  stack = await startStack();
  channel = await openChannel(stack.service.url);
  counter = 0;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await stack.close();
});

async function sealedTurn(outerOrigin: string | undefined, options: { token?: string; sealedHeaders?: Record<string, string>; body?: string } = {}): Promise<{ outer: Response; reply: SealedReply }> {
  counter += 1;
  const head = {
    method: "POST",
    path: turnPath(stack.assistant.assistantID, stack.conversation.conversationID),
    headers: { authorization: `Bearer ${options.token ?? (await stack.token())}`, "content-type": "application/json", ...options.sealedHeaders },
  };
  const body = new TextEncoder().encode(options.body ?? JSON.stringify({ message: { text: "Hi" } }));
  const outer = await postFrame(channel, await sealFrame(channel, counter, head, body), { origin: outerOrigin });
  return { outer, reply: await readReply(channel, counter, outer) };
}

function errorOf(reply: SealedReply): unknown {
  return [reply.head.status, JSON.parse(reply.text)];
}

function variableMessages(): string[] {
  return modelRequests(stack.fake).map((request) => /Prompt Variables of this conversation, as JSON: .*/.exec(tailBlock(JSON.parse(request.body) as ChatRequest))?.[0] ?? "");
}

describe("allowed origins", () => {
  it("admit an allowed exact origin read from the outer request, whose answer any origin may read", async () => {
    const { outer, reply } = await sealedTurn(allowed);
    expect([outer.status, outer.headers.get("access-control-allow-origin"), reply.head.status]).toEqual([200, "*", 200]);
    expect(reply.text).toContain("turn.completed");
    expect(Object.keys(reply.head.headers).filter((name) => name.startsWith("access-control-"))).toEqual([]);
  });

  it("refuse foreign, null and other-scheme origins inside the seal, and accept a request without any origin", async () => {
    for (const origin of ["https://evil.example", "null", "http://app.example.com", `${allowed}/`]) {
      const { outer, reply } = await sealedTurn(origin);
      expect([outer.status, errorOf(reply)]).toEqual([200, [403, { error: "originNotAllowed" }]]);
    }
    const scripted = await sealedTurn(undefined);
    expect([scripted.reply.head.status, scripted.reply.text.includes("turn.completed")]).toEqual([200, true]);
  });

  it("ignore an origin sealed inside the request", async () => {
    const smuggled = await sealedTurn(undefined, { sealedHeaders: { origin: "https://evil.example" } });
    expect(smuggled.reply.head.status).toBe(200);
    const masked = await sealedTurn("https://evil.example", { sealedHeaders: { origin: allowed } });
    expect(errorOf(masked.reply)).toEqual([403, { error: "originNotAllowed" }]);
  });

  it("are checked once the token is authentic, before its expiry", async () => {
    expect((await sealedTurn(allowed, { body: "{" })).reply.head.status).toBe(400);
    const token = await stack.token();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60 * 1000);
    expect(errorOf((await sealedTurn(allowed, { token, body: "{}" })).reply)).toEqual([401, { error: "tokenExpired" }]);
    expect(errorOf((await sealedTurn("https://evil.example", { token, body: "{}" })).reply)).toEqual([403, { error: "originNotAllowed" }]);
    expect(errorOf((await sealedTurn(allowed, { token: "wst_forged", body: "{}" })).reply)).toEqual([401, { error: "unauthenticated" }]);
  });
});

describe("Prompt Variables", () => {
  it("cannot be sent by the browser: a Turn body carrying variables is refused", async () => {
    const { reply } = await sealedTurn(undefined, { body: JSON.stringify({ message: { text: "Hi" }, promptVariables: { plan: "free" } }) });
    expect(reply.head.status).toBe(400);
    expect(modelRequests(stack.fake)).toEqual([]);
  });

  it("come only from the token: changed variables reach the next Turn after a renewal", async () => {
    expect(await stack.conversation.sendMessage("first")).toMatchObject({ status: "completed" });
    stack.promptVariables.plan = "enterprise";
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 14 * 60 * 1000);
    expect(await stack.conversation.sendMessage("second")).toMatchObject({ status: "completed" });
    expect(variableMessages()).toEqual(['Prompt Variables of this conversation, as JSON: {"plan":"pro"}', 'Prompt Variables of this conversation, as JSON: {"plan":"enterprise"}']);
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
  it("passes sealed through the channel, the outer request carrying none of it", async () => {
    const mint = await call<{ token: string }>(stack.service.url, "POST", sessionTokenPath(stack.assistant.assistantID), {
      key: stack.key,
      body: { endUserID: "\u0001".repeat(256), promptVariables: { plan: "\u0001".repeat(1363) } },
    });
    expect([mint.status, mint.body.token.length > 13_000]).toEqual([201, true]);
    const opened = await serviceFetch(`${stack.service.url}${conversationsPath(stack.assistant.assistantID)}`, { method: "POST", headers: { authorization: `Bearer ${mint.body.token}`, origin: allowed } });
    const { conversationID } = (await opened.json()) as { conversationID: string };
    const response = await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, conversationID), JSON.stringify({ message: { text: "Hi" } }), mint.body.token, { origin: allowed });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("turn.completed");
  });
});
