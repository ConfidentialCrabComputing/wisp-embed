import { createHmac, randomBytes } from "node:crypto";
import { turnPath } from "@usewisp/embed-protocol/turn";
import type { ConversationEvent } from "@usewisp/embed-sdk/turnStream";
import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cacheKeyPurpose } from "../../src/modelStream.js";
import { deriveKey } from "../../src/rootKey.js";
import { servicePrompt } from "../../src/servicePrompt.js";
import { createTestAssistant } from "../helpers/api.js";
import { isTitleRequest, serviceCredential } from "../helpers/fakeProxy.js";
import { errorMarker } from "../helpers/fakeStreams.js";
import type { Scenario } from "../helpers/fakeStreams.js";
import { memberAuthConfig } from "../helpers/memberTokens.js";
import { createConversationFor, linkClerkOrganization, modelRequests, postTurn, rawFrames, rootKey, serviceConfig, startStack, startTestService, unlinkClerkOrganization, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { serviceFetch } from "../helpers/sealed.js";
import { textReply } from "../helpers/tools.js";

let stack: Stack | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await stack?.close();
  stack = undefined;
});

async function send(text: string): Promise<{ events: ConversationEvent[]; outcome: unknown }> {
  const events: ConversationEvent[] = [];
  const outcome = await stack?.conversation.sendMessage(text, {
    onEvent: (event) => {
      if ("seq" in event) {
        events.push(event);
      }
    },
  });
  return { events, outcome };
}

describe("a Turn from the SDK through the service to the model", () => {
  it("streams numbered text deltas and exactly one completed event, with the timings of the provider that answered", async () => {
    stack = await startStack();
    stack.fake.set({ deltas: ["Hello", " there", "!"] });
    const { events, outcome } = await send("Hi");
    expect(outcome).toEqual({ status: "completed", text: "Hello there!" });
    expect(events).toEqual([
      { seq: 1, kind: "turn.started", turnID: expect.any(String) },
      { seq: 2, kind: "text.delta", text: "Hello" },
      { seq: 3, kind: "text.delta", text: " there" },
      { seq: 4, kind: "text.delta", text: "!" },
      { seq: 5, kind: "turn.completed", timings: expect.objectContaining({ providerID: "fake-a", waitMs: expect.any(Number), firstTokenMs: expect.any(Number) }) },
    ]);
    expect(stack.logs).toEqual([{ route: "tunnel", status: 200, durationMs: expect.any(Number) }]);
  });

  it("calls wisp-proxy with the service credential, the Assistant's model pinned to its first evaluated provider, temperature 0, streaming and usage", async () => {
    stack = await startStack();
    await send("Hi");
    const chat = modelRequests(stack.fake)[0];
    expect(chat?.headers["x-wisp-proxy-auth"]).toBe(`Bearer ${serviceCredential}`);
    expect(chat?.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(chat?.body ?? "{}")).toEqual({
      model: "fake-a:fixed:fake-model",
      messages: [
        { role: "system", content: `${servicePrompt}\n\nYou help the user of the {{plan}} plan.` },
        { role: "user", content: expect.stringMatching(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\] Hi$/) },
        { role: "user", content: expect.stringMatching(/^<system-reminder>\nCurrent time: \S+Z\n\nPrompt Variables of this conversation, as JSON: \{"plan":"pro"\}\n<\/system-reminder>$/) },
      ],
      temperature: 0,
      max_tokens: 4096,
      stream: true,
      stream_options: { include_usage: true },
    });
  });

  it("numbers each Turn from 1 and copies the number to the SSE id", async () => {
    stack = await startStack();
    await send("first");
    const response = await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), JSON.stringify({ message: { text: "second" } }), await stack.token());
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-cache, no-transform");
    const frames = rawFrames(await response.text());
    expect(frames.map((frame) => [frame.eventID, frame.event.seq])).toEqual([
      ["1", 1],
      ["2", 2],
      ["3", 3],
      ["4", 4],
    ]);
  });

  const failures: [Scenario, { reason: string; detail?: string }][] = [
    ["unavailable", { reason: "modelUnavailable" }],
    ["html", { reason: "modelUnavailable" }],
    ["noMetadata", { reason: "modelFailed", detail: "responseInvalid" }],
    ["badMetadata", { reason: "modelFailed", detail: "responseInvalid" }],
    ["partialMetadata", { reason: "modelFailed", detail: "responseInvalid" }],
    ["otherModel", { reason: "modelMismatch" }],
    ["malformedChunk", { reason: "modelFailed", detail: "responseInvalid" }],
    ["inBandError", { reason: "modelFailed", detail: "responseInvalid" }],
    ["dropMidStream", { reason: "modelFailed", detail: "streamBroken" }],
    ["stall", { reason: "modelFailed", detail: "stalled" }],
    ["noFinish", { reason: "modelFailed", detail: "streamIncomplete" }],
    ["noDone", { reason: "modelFailed", detail: "streamIncomplete" }],
    ["lengthLimited", { reason: "modelFailed", detail: "outputTokenLimit" }],
    ["noUsage", { reason: "modelFailed", detail: "usageMissing" }],
  ];

  it.each(failures)("ends a %s model call with one failed event (%o), whose detail is stored and holds nothing of the provider", async (scenario, failure) => {
    stack = await startStack();
    stack.fake.set({ scenario });
    const { events, outcome: result } = await send("Hi");
    const { partialText: _partialText, ...ended } = result as { partialText?: string };
    expect(ended).toStrictEqual({ status: "failed", endedBy: "service", ...failure });
    const terminals = events.filter((event) => event.kind === "turn.completed" || event.kind === "turn.failed");
    expect(terminals).toStrictEqual([{ seq: events.length, kind: "turn.failed", failure }]);
    expect(JSON.stringify(events)).not.toContain(errorMarker);
    const stored = await stack.conversation.read();
    expect(stored.entries.at(-1)).toMatchObject({ kind: "turnFailed", ...failure });
    expect(JSON.stringify(stored)).not.toContain(errorMarker);
  });

  it("names a length finish after reasoning with no visible text, and keeps the detail when the Turn is read back after its response was lost", async () => {
    stack = await startStack();
    const reasoning = { data: { choices: [{ index: 0, delta: { content: null, reasoning_content: `thinking ${errorMarker}` }, finish_reason: null }] } };
    stack.fake.set({ responder: () => [reasoning, reasoning, { data: { choices: [{ index: 0, delta: { content: null }, finish_reason: "length" }] } }] });
    const { events, outcome } = await send("Think");
    expect(outcome).toStrictEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "outputTokenLimit" });
    expect(events.filter((event) => event.kind === "text.delta")).toEqual([]);
    expect(JSON.stringify(events)).not.toContain(errorMarker);
    const stored = (await stack.conversation.read()).entries.at(-1);
    expect(stored).toMatchObject({ kind: "turnFailed", reason: "modelFailed", detail: "outputTokenLimit" });
    expect(stored).not.toHaveProperty("partialText");
    expect(JSON.stringify(stored)).not.toContain(errorMarker);
  });

  it("names a finish reason it does not know an invalid response, keeping the text before it", async () => {
    stack = await startStack();
    stack.fake.set({ responder: () => [{ data: { choices: [{ index: 0, delta: { content: "Some" }, finish_reason: null }] } }, { data: { choices: [{ index: 0, delta: {}, finish_reason: "content_filter" }] } }] });
    const { outcome } = await send("Filtered");
    expect(outcome).toStrictEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "responseInvalid", partialText: "Some" });
  });

  it("starts the first token at the first reasoning delta, so the speed covers the reasoning tokens the provider counts", async () => {
    stack = await startStack();
    const reasoning = (text: string) => ({ data: { choices: [{ index: 0, delta: { reasoning_content: text }, finish_reason: null }] } });
    stack.fake.set({ frameDelayMs: 150, responder: () => [reasoning("Let me"), reasoning(" think."), ...textReply("Hi")] });
    const { events, outcome } = await send("Hi");
    expect(outcome).toEqual({ status: "completed", text: "Hi" });
    expect(events.at(-1)).toMatchObject({ kind: "turn.completed", timings: { providerID: "fake-a", outputTokensPerSecond: expect.any(Number) } });
  });

  it.each<Scenario>(["dropAfterDone", "holdAfterDone"])("completes a reply whose stream breaks or lingers after [DONE] (%s)", async (scenario) => {
    stack = await startStack();
    stack.fake.set({ scenario });
    const { events, outcome } = await send("Hi");
    expect(outcome).toEqual({ status: "completed", text: "Hello world" });
    expect(events.filter((event) => event.kind === "turn.completed" || event.kind === "turn.failed")).toEqual([{ seq: events.length, kind: "turn.completed", timings: expect.objectContaining({ providerID: "fake-a" }) }]);
  });

  it("fails as unreachable once no evaluated provider can be reached", async () => {
    stack = await startStack({ proxyURL: "http://127.0.0.1:1" });
    expect((await send("Hi")).outcome).toEqual({ status: "failed", reason: "modelUnavailable", endedBy: "service" });
    expect(stack.fake.requests.filter((request) => request.path === "/v1/chat/completions")).toEqual([]);
  });

  it("refuses a resolved_model other than the configured one instead of accepting the proxy's default", async () => {
    stack = await startStack();
    stack.fake.set({ scenario: "otherModel", deltas: ["from the default model"] });
    const { events } = await send("Hi");
    expect(events.filter((event) => event.kind === "text.delta")).toEqual([]);
  });

  it("sends each Assistant's own cache key, an HMAC of its ID, on its Turns and title calls", async () => {
    stack = await startStack();
    await send("Hi");
    await waitFor(async () => stack?.fake.requests.some((request) => isTitleRequest(request.body)) === true);
    const other = await createTestAssistant(stack.service.url, stack.key);
    expect(await (await createConversationFor(stack.service.url, stack.key, other.assistantID)).conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
    const secret = deriveKey(rootKey, cacheKeyPurpose);
    const expected = (assistantID: string) => createHmac("sha256", secret).update(assistantID).digest("hex");
    const keys = stack.fake.requests.filter((request) => request.path === "/v1/chat/completions").map((request) => [isTitleRequest(request.body), request.headers["x-wisp-cache-key"]]);
    expect(keys.slice(0, 3)).toEqual([
      [false, expected(stack.assistant.assistantID)],
      [true, expected(stack.assistant.assistantID)],
      [false, expected(other.assistantID)],
    ]);
  });

  it("refuses a Turn unless the Organization's Clerk link verifies, then names it on Turn and title calls", async () => {
    stack = await startStack({ memberAuth: memberAuthConfig("http://127.0.0.1:1/jwks") });
    await unlinkClerkOrganization(stack.organization.organizationID);
    expect(await stack.client.startConversation().sendMessage("No Clerk organization")).toMatchObject({ status: "failed", reason: "refused", httpStatus: 403, code: "organizationNotLinked" });
    await linkClerkOrganization(stack.organization.organizationID, randomBytes(32));
    expect(await stack.client.startConversation().sendMessage("Wrong binding")).toMatchObject({ status: "failed", reason: "refused", httpStatus: 403, code: "organizationNotLinked" });
    expect(modelRequests(stack.fake)).toEqual([]);
    const clerkOrganizationID = await linkClerkOrganization(stack.organization.organizationID);
    expect(await stack.client.startConversation().sendMessage("Bound")).toMatchObject({ status: "completed" });
    await waitFor(() => stack?.fake.requests.some((request) => isTitleRequest(request.body)) ?? false);
    const chats = stack.fake.requests.filter((request) => request.path === "/v1/chat/completions").map((request) => [isTitleRequest(request.body), request.headers["x-wisp-org"]]);
    expect(chats).toEqual([
      [false, clerkOrganizationID],
      [true, clerkOrganizationID],
    ]);
  });

  it("refuses the Turn, calling no model, when the Clerk organization lookup fails on every attempt", async () => {
    stack = await startStack({ memberAuth: memberAuthConfig("http://127.0.0.1:1/jwks") });
    await linkClerkOrganization(stack.organization.organizationID);
    const query = pg.Pool.prototype.query;
    let lookups = 0;
    vi.spyOn(pg.Pool.prototype, "query").mockImplementation(function (this: pg.Pool, ...args: Parameters<pg.Pool["query"]>) {
      if (typeof args[0] === "string" && args[0].startsWith("SELECT clerk_organization_id")) {
        lookups += 1;
        return Promise.reject(new Error("database down"));
      }
      return Reflect.apply(query, this, args);
    } as pg.Pool["query"]);
    expect((await send("Hi")).outcome).toMatchObject({ status: "failed", reason: "refused", httpStatus: 503, code: "organizationUnavailable" });
    expect(lookups).toBe(3);
    expect(modelRequests(stack.fake)).toEqual([]);
  });

  it("refuses every Turn when Member sign-in is not configured, since no Organization can be linked", async () => {
    stack = await startStack({ memberAuth: undefined });
    expect((await send("Hi")).outcome).toMatchObject({ status: "failed", reason: "refused", httpStatus: 403, code: "organizationNotLinked" });
    expect(modelRequests(stack.fake)).toEqual([]);
  });

  it("fails Turns modelUnavailable when the proxy refuses the service credential", async () => {
    stack = await startStack({ proxyServiceCredential: "wrong-service-credential-000000000000" });
    expect((await send("one")).outcome).toEqual({ status: "failed", reason: "modelUnavailable", endedBy: "service" });
    expect([stack.fake.modelListReads.map((request) => request.authValid), modelRequests(stack.fake)]).toEqual([[false], []]);
  });

  it("finishes and stores the Turn when the browser goes away", async () => {
    stack = await startStack();
    stack.fake.set({ deltas: ["Still", " answered"], frameDelayMs: 60 });
    const controller = new AbortController();
    const pending = stack.conversation.sendMessage("Hi", {
      signal: controller.signal,
      onEvent: (event) => {
        if (event.kind === "turn.started") {
          controller.abort();
        }
      },
    });
    expect(await pending).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    await waitFor(async () => (await stack?.conversation.read())?.entries.length === 2);
    expect(stack.fake.disconnects()).toBe(0);
    const record = await stack.conversation.read();
    expect(record.entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage"]);
    expect(record.entries[1]).toMatchObject({ text: "Still answered" });
  });

  it("refuses to start on a port already in use and releases PostgreSQL", async () => {
    stack = await startStack();
    const port = Number(new URL(stack.service.url).port);
    await expect(startTestService(serviceConfig(stack.fake, { port }), () => undefined)).rejects.toThrow("could not listen");
  });

  it("refuses a token on another Assistant's path, a body not sent as JSON with 415 and an invalid message with 400 before opening a stream, the SDK refusing a 16,385-byte text before sending it", async () => {
    stack = await startStack();
    const elsewhere = await postTurn(stack.service.url, turnPath("nobody", stack.conversation.conversationID), JSON.stringify({ message: { text: "Hi" } }), await stack.token());
    expect([elsewhere.status, await elsewhere.json()]).toEqual([401, { error: "unauthenticated" }]);
    expect(await stack.conversation.sendMessage("")).toEqual({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 400, code: "invalidRequest" });
    await expect(stack.conversation.sendMessage(`${"é".repeat(8_192)}a`)).rejects.toMatchObject({ name: "InvalidMessage", reason: "textTooLong" });
    const tooLong = await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), JSON.stringify({ message: { text: `${"é".repeat(8_192)}a` } }), await stack.token());
    expect([tooLong.status, ((await tooLong.json()) as { issues: unknown }).issues]).toEqual([400, [{ path: "message.text", message: "The message is longer than 16 KB" }]]);
    const message = JSON.stringify({ message: { text: "Hi" } });
    expect((await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), message, await stack.token(), { "content-type": "text/plain" })).status).toBe(415);
    expect((await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), message, await stack.token(), { "content-type": "application/jsonp" })).status).toBe(415);
    const huge = await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), "x".repeat(20_000_000), await stack.token());
    expect(huge.status).toBe(413);
    const unknownRoute = await serviceFetch(`${stack.service.url}/v1/other`);
    expect(unknownRoute.status).toBe(404);
    expect(stack.fake.requests).toEqual([]);
  });

  it("refuses to start when PostgreSQL is unreachable", async () => {
    stack = await startStack();
    const unreachable = serviceConfig(stack.fake, { databaseURL: "postgres://wisp:wisp@127.0.0.1:1/none" });
    await expect(startTestService(unreachable, () => undefined)).rejects.toThrow("The database is unreachable");
  });
});
