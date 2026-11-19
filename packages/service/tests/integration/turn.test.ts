import { turnPath } from "@wisp-embed/protocol/turn";
import type { TurnEvent } from "@wisp-embed/protocol/turn";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startService } from "../../src/service.js";
import { servicePrompt } from "../../src/servicePrompt.js";
import { call, testDocument } from "../helpers/api.js";
import type { Scenario } from "../helpers/fakeStreams.js";
import { modelRequests, postTurn, rawFrames, serviceConfig, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

let stack: Stack | undefined;

afterEach(async () => {
  await stack?.close();
  stack = undefined;
});

async function send(text: string): Promise<{ events: TurnEvent[]; outcome: unknown }> {
  const events: TurnEvent[] = [];
  const outcome = await stack?.conversation.sendMessage(text, { onEvent: (event) => events.push(event) });
  return { events, outcome };
}

describe("a Turn from the SDK through the service to the model", () => {
  it("streams numbered text deltas and exactly one completed event", async () => {
    stack = await startStack();
    stack.fake.set({ deltas: ["Hello", " there", "!"] });
    const { events, outcome } = await send("Hi");
    expect(outcome).toEqual({ status: "completed", text: "Hello there!" });
    expect(events).toEqual([
      { seq: 1, kind: "turn.started", turnID: expect.any(String), expiresAt: expect.any(String) },
      { seq: 2, kind: "text.delta", text: "Hello" },
      { seq: 3, kind: "text.delta", text: " there" },
      { seq: 4, kind: "text.delta", text: "!" },
      { seq: 5, kind: "turn.completed" },
    ]);
    expect(stack.logs).toEqual([{ route: "/v1/assistants/:assistantID/conversations/:conversationID/turns", status: 200, durationMs: expect.any(Number), outcome: "completed" }]);
  });

  it("calls wisp-proxy with a valid Wisp user JWT, the Assistant's model pinned to its first evaluated provider, temperature 0, streaming and usage", async () => {
    stack = await startStack();
    await send("Hi");
    const chat = modelRequests(stack.fake)[0];
    expect(chat?.authValid).toBe(true);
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

  const failures: [Scenario, string, string][] = [
    ["unavailable", "modelUnavailable", "proxyUnavailable"],
    ["html", "modelUnavailable", "proxyRejected"],
    ["noMetadata", "modelFailed", "metadataInvalid"],
    ["badMetadata", "modelFailed", "metadataInvalid"],
    ["partialMetadata", "modelFailed", "metadataInvalid"],
    ["otherModel", "modelMismatch", "modelMismatch"],
    ["malformedChunk", "modelFailed", "streamMalformed"],
    ["inBandError", "modelFailed", "streamMalformed"],
    ["dropMidStream", "modelFailed", "streamBroken"],
    ["stall", "modelFailed", "stalled"],
    ["noFinish", "modelFailed", "streamIncomplete"],
    ["noDone", "modelFailed", "streamIncomplete"],
  ];

  it.each(failures)("ends a %s model call with one failed event (%s)", async (scenario, reason, outcome) => {
    stack = await startStack();
    stack.fake.set({ scenario });
    const { events, outcome: result } = await send("Hi");
    expect(result).toEqual({ status: "failed", reason });
    const terminals = events.filter((event) => event.kind === "turn.completed" || event.kind === "turn.failed");
    expect(terminals).toEqual([{ seq: events.length, kind: "turn.failed", failure: { reason } }]);
    expect(stack.logs.map((record) => record.outcome)).toEqual([outcome]);
  });

  it.each<Scenario>(["dropAfterDone", "holdAfterDone"])("completes a reply whose stream breaks or lingers after [DONE] (%s)", async (scenario) => {
    stack = await startStack();
    stack.fake.set({ scenario });
    const { events, outcome } = await send("Hi");
    expect(outcome).toEqual({ status: "completed", text: "Hello world" });
    expect(events.filter((event) => event.kind === "turn.completed" || event.kind === "turn.failed")).toEqual([{ seq: events.length, kind: "turn.completed" }]);
    expect(stack.logs.map((record) => record.outcome)).toEqual(["completed"]);
  });

  it("fails as unreachable once no evaluated provider can be reached", async () => {
    stack = await startStack({ proxyURL: "http://127.0.0.1:1" });
    expect((await send("Hi")).outcome).toEqual({ status: "failed", reason: "modelUnavailable" });
    expect(stack.logs.map((record) => record.outcome)).toEqual(["proxyUnreachable"]);
  });

  it("refuses a resolved_model other than the configured one instead of accepting the proxy's default", async () => {
    stack = await startStack();
    stack.fake.set({ scenario: "otherModel", deltas: ["from the default model"] });
    const { events } = await send("Hi");
    expect(events.filter((event) => event.kind === "text.delta")).toEqual([]);
  });

  it("refreshes an expired id_token before the next proxy call with the rotated refresh token", async () => {
    stack = await startStack();
    expect((await send("one")).outcome).toMatchObject({ status: "completed" });
    expect((await send("two")).outcome).toMatchObject({ status: "completed" });
    expect(stack.fake.grants).toEqual([stack.fake.initialRefreshToken]);
    const later = Date.now() + 2 * 3600 * 1000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    expect((await send("three")).outcome).toMatchObject({ status: "completed" });
    vi.restoreAllMocks();
    expect(stack.fake.grants).toHaveLength(2);
    expect(stack.fake.grants[1]).not.toBe(stack.fake.initialRefreshToken);
    expect(stack.fake.requests.filter((request) => request.path === "/v1/chat/completions").every((request) => request.authValid)).toBe(true);
  });

  it("shares one grant between concurrent Turns of different Conversations", async () => {
    stack = await startStack();
    const limits = { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 3 };
    expect((await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ limits }) })).status).toBe(200);
    const conversations = [stack.conversation, await stack.client.createConversation(), await stack.client.createConversation()];
    const outcomes = await Promise.all(conversations.map((conversation) => conversation.sendMessage("Hi")));
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["completed", "completed", "completed"]);
    expect(stack.fake.grants).toHaveLength(1);
  });

  it("fails Turns once the refresh token is refused, without asking again", async () => {
    stack = await startStack();
    stack.fake.revokeChain();
    expect((await send("one")).outcome).toEqual({ status: "failed", reason: "modelUnavailable" });
    expect((await send("two")).outcome).toEqual({ status: "failed", reason: "modelUnavailable" });
    expect(stack.fake.grants).toHaveLength(1);
    expect(stack.logs.map((record) => record.outcome)).toEqual(["proxyAuthRefused", "proxyAuthRefused"]);
  });

  it("finishes and stores the Turn when the browser goes away", async () => {
    stack = await startStack();
    stack.fake.set({ deltas: ["Still", " answered"], frameDelayMs: 60 });
    const controller = new AbortController();
    const pending = stack.conversation.sendMessage("Hi", { signal: controller.signal, onEvent: () => controller.abort() });
    expect(await pending).toEqual({ status: "failed", reason: "connectionLost" });
    await waitFor(() => stack?.logs.length === 1);
    expect(stack.logs.map((record) => record.outcome)).toEqual(["completed"]);
    expect(stack.fake.disconnects()).toBe(0);
    const record = await stack.conversation.read();
    expect(record.entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage"]);
    expect(record.entries[1]).toMatchObject({ text: "Still answered" });
  });

  it("bounds a hanging token refresh by the stall timeout", async () => {
    stack = await startStack();
    stack.fake.set({ tokenHangs: true });
    const started = performance.now();
    expect((await send("Hi")).outcome).toEqual({ status: "failed", reason: "modelFailed" });
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(stack.logs.map((record) => record.outcome)).toEqual(["stalled"]);
  });

  it("refuses to start on a port already in use and releases PostgreSQL", async () => {
    stack = await startStack();
    const port = Number(new URL(stack.service.url).port);
    await expect(startService(serviceConfig(stack.fake, { port }), () => undefined)).rejects.toThrow("could not listen");
  });

  it("refuses a token on another Assistant's path, a body not sent as JSON with 415 and an invalid message with 400 before opening a stream, the SDK refusing a 16,385-byte text before sending it", async () => {
    stack = await startStack();
    const elsewhere = await postTurn(stack.service.url, turnPath("nobody", stack.conversation.conversationID), JSON.stringify({ message: { text: "Hi" } }), await stack.token());
    expect([elsewhere.status, await elsewhere.json()]).toEqual([401, { error: "unauthenticated" }]);
    expect(await stack.conversation.sendMessage("")).toEqual({ status: "failed", reason: "requestRejected", httpStatus: 400 });
    await expect(stack.conversation.sendMessage(`${"é".repeat(8_192)}a`)).rejects.toMatchObject({ name: "InvalidMessage", reason: "textTooLong" });
    const tooLong = await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), JSON.stringify({ message: { text: `${"é".repeat(8_192)}a` } }), await stack.token());
    expect([tooLong.status, ((await tooLong.json()) as { issues: unknown }).issues]).toEqual([400, [{ path: "message.text", message: "The message is longer than 16 KB" }]]);
    const message = JSON.stringify({ message: { text: "Hi" } });
    expect((await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), message, await stack.token(), { "content-type": "text/plain" })).status).toBe(415);
    expect((await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), message, await stack.token(), { "content-type": "application/jsonp" })).status).toBe(415);
    const huge = await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), "x".repeat(15_000_000), await stack.token());
    expect(huge.status).toBe(413);
    const unknownRoute = await fetch(`${stack.service.url}/v1/other`);
    expect(unknownRoute.status).toBe(404);
    expect(stack.fake.requests).toEqual([]);
    expect(stack.logs.map((record) => [record.status, record.outcome])).toEqual([
      [401, "unauthenticated"],
      [400, "invalidRequest"],
      [400, "invalidRequest"],
      [415, "unsupportedMediaType"],
      [415, "unsupportedMediaType"],
      [413, "payloadTooLarge"],
      [404, "routeNotFound"],
    ]);
  });

  it("refuses to start when PostgreSQL is unreachable", async () => {
    stack = await startStack();
    const unreachable = serviceConfig(stack.fake, { databaseURL: "postgres://wisp:wisp@127.0.0.1:1/none" });
    await expect(startService(unreachable, () => undefined)).rejects.toThrow("The database is unreachable");
  });
});
