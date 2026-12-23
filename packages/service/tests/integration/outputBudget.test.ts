import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { call, operatorToken, testDocument } from "../helpers/api.js";
import { chunk } from "../helpers/fakeStreams.js";
import { databaseURL, fixtureCatalogue, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { clientTools, requestBodies, textReply, toolCallReply, transcript } from "../helpers/tools.js";
import type { ChatRequest } from "../helpers/tools.js";

let stack: Stack;
const database = new pg.Pool({ connectionString: databaseURL });

function budgetCatalogue(contextTokens: number): string {
  const fixture = fixtureCatalogue();
  const models = fixture.models.map((model) => ({ ...model, contextTokens }));
  const path = join(mkdtempSync(join(tmpdir(), "budget-")), "catalogue.json");
  writeFileSync(path, JSON.stringify({ ...fixture, models: [models[0], { ...models[1], outputTokens: 16_384 }] }));
  return path;
}

async function useModel(model: string): Promise<void> {
  await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ model, clientTools }) });
}

async function lastUsage(): Promise<{ output_tokens: number; estimated: boolean } | undefined> {
  const { rows } = await database.query<{ output_tokens: number; estimated: boolean }>("SELECT output_tokens, estimated FROM usage_records WHERE assistant_id = $1 AND kind = 'turn' ORDER BY created_at DESC LIMIT 1", [stack.assistant.assistantID]);
  return rows[0];
}

async function heldTokens(): Promise<number[]> {
  const { rows } = await database.query<{ tokens: number }>("SELECT tokens FROM usage_holds WHERE assistant_id = $1", [stack.assistant.assistantID]);
  return rows.map((row) => row.tokens);
}

function firstQuestion(request: ChatRequest | undefined): string {
  return (transcript(request).find((message) => message.role === "user")?.content ?? "").split(" ")[0] ?? "";
}

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

describe("a model's own output budget", () => {
  beforeEach(async () => {
    stack = await startStack({ modelCataloguePath: budgetCatalogue(131_072) });
  });

  it("is sent as max_tokens and held for the Turn: 4,096 by default, 16,384 for the model that sets it", async () => {
    stack.fake.set({ frameDelayMs: 100 });
    await useModel("fake-other");
    const running = stack.conversation.sendMessage("Hold");
    await waitFor(async () => (await heldTokens()).length === 1);
    const [held = 0] = await heldTokens();
    expect(await running).toMatchObject({ status: "completed" });
    await useModel("fake-model");
    expect(await stack.conversation.sendMessage("Again")).toMatchObject({ status: "completed" });
    expect(requestBodies(stack.fake).map((request) => request.max_tokens)).toEqual([16_384, 4_096]);
    expect([held > 16_384, held < 16_384 + 2_000]).toEqual([true, true]);
  });

  it("lets a reply pass 8,192 tokens and meters the usage the provider reports", async () => {
    await useModel("fake-other");
    stack.fake.set({ responder: () => [...textReply("w ".repeat(20_000)), { data: { choices: [], usage: { prompt_tokens: 900, completion_tokens: 13_000 } } }] });
    expect(await stack.conversation.sendMessage("Long")).toMatchObject({ status: "completed" });
    expect(await lastUsage()).toEqual({ output_tokens: 13_000, estimated: false });
  });

  it("fails a length finish after half a call outputTokenLimit, with no call shown, stored or run, and meters the usage sent after the finish", async () => {
    await useModel("fake-other");
    const handler = vi.fn(() => "ran");
    stack.client.registerTool("getBalance", handler);
    stack.fake.set({ responder: () => [...toolCallReply([{ callID: "half", name: "getBalance", parts: ['{"curr'] }], "length"), { data: { choices: [], usage: { prompt_tokens: 900, completion_tokens: 16_384 } } }] });
    const events: string[] = [];
    expect(await stack.conversation.sendMessage("Cut", { onEvent: (event) => events.push(event.kind) })).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "outputTokenLimit" });
    expect([events.includes("tool.call"), handler.mock.calls.length]).toEqual([false, 0]);
    expect((await stack.conversation.read()).entries.some((entry) => entry.kind === "toolCalls")).toBe(false);
    expect(await lastUsage()).toEqual({ output_tokens: 16_384, estimated: false });
  });

  it("fails a length finish as soon as its usage arrives, without reading the rest of the stream", async () => {
    await stack.close();
    stack = await startStack({ modelCataloguePath: budgetCatalogue(131_072), stallTimeoutMs: 20_000 });
    await useModel("fake-other");
    const usage = { data: { choices: [], usage: { prompt_tokens: 900, completion_tokens: 16_384 } } };
    const filler = Array.from({ length: 60 }, () => ({ data: { choices: [] } }));
    stack.fake.set({ frameDelayMs: 200, responder: () => [chunk(null, "length"), usage, ...filler] });
    const started = performance.now();
    expect(await stack.conversation.sendMessage("Cut")).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "outputTokenLimit" });
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(await lastUsage()).toEqual({ output_tokens: 16_384, estimated: false });
  });

  it("stops waiting for the usage of a length finish after 5 s, even when empty chunks keep coming", async () => {
    await stack.close();
    stack = await startStack({ modelCataloguePath: budgetCatalogue(131_072), stallTimeoutMs: 20_000 });
    await useModel("fake-other");
    const filler = Array.from({ length: 60 }, () => ({ data: { choices: [] } }));
    stack.fake.set({ frameDelayMs: 200, responder: () => [chunk(null, "length"), ...filler] });
    const started = performance.now();
    expect(await stack.conversation.sendMessage("Cut")).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "outputTokenLimit" });
    expect(performance.now() - started).toBeLessThan(9_000);
    expect(await lastUsage()).toEqual({ output_tokens: 16_384, estimated: true });
  });

  it("meters the usage sent with or after a length finish, not a partial report sent before it", async () => {
    await useModel("fake-other");
    const early = { data: { choices: [{ index: 0, delta: { content: "" } }], usage: { prompt_tokens: 900, completion_tokens: 0 } } };
    stack.fake.set({ responder: () => [early, chunk(null, "length")] });
    expect(await stack.conversation.sendMessage("Early")).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "outputTokenLimit" });
    expect(await lastUsage()).toEqual({ output_tokens: 16_384, estimated: true });
    stack.fake.set({ responder: () => [early, chunk(null, "length"), { data: { choices: [], usage: { prompt_tokens: 900, completion_tokens: 16_000 } } }] });
    expect(await stack.conversation.sendMessage("Late")).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "outputTokenLimit" });
    expect(await lastUsage()).toEqual({ output_tokens: 16_000, estimated: false });
    const finishWithUsage = { data: { choices: [{ index: 0, delta: {}, finish_reason: "length" }], usage: { prompt_tokens: 900, completion_tokens: 15_000 } } };
    stack.fake.set({ responder: () => [early, finishWithUsage] });
    expect(await stack.conversation.sendMessage("Same")).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "outputTokenLimit" });
    expect(await lastUsage()).toEqual({ output_tokens: 15_000, estimated: false });
  });

  it("meters a length finish with no usage, or a broken stream after it, as the whole output budget, and still names outputTokenLimit", async () => {
    await useModel("fake-other");
    const reasoning = { data: { choices: [{ index: 0, delta: { content: null, reasoning_content: "thinking" }, finish_reason: null }] } };
    const endings = [[{ data: { choices: [], usage: null } }], [{ data: "not json" }], [{ data: { choices: [{ index: 0, delta: { content: "late" }, finish_reason: null }], usage: null } }]];
    for (const ending of endings) {
      stack.fake.set({ responder: () => [reasoning, chunk(null, "length"), ...ending] });
      const events: string[] = [];
      expect(await stack.conversation.sendMessage("Think", { onEvent: (event) => events.push(event.kind) })).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "outputTokenLimit" });
      expect(events).not.toContain("text.delta");
      expect(await lastUsage()).toEqual({ output_tokens: 16_384, estimated: true });
    }
  });
});

describe("a model's own output budget near the end of the context", () => {
  beforeEach(async () => {
    stack = await startStack({ modelCataloguePath: budgetCatalogue(32_768) });
  });

  it("leaves out the oldest messages for the model with the larger budget only", async () => {
    await useModel("fake-model");
    stack.fake.set({ responder: () => textReply("ok") });
    for (let index = 0; index < 12; index += 1) {
      expect(await stack.conversation.sendMessage(`m${index} ${"x".repeat(4_000)}`)).toMatchObject({ status: "completed" });
    }
    expect(firstQuestion(requestBodies(stack.fake).at(-1))).toBe("m0");
    await useModel("fake-other");
    expect(await stack.conversation.sendMessage("m12 last")).toMatchObject({ status: "completed" });
    expect(firstQuestion(requestBodies(stack.fake).at(-1))).not.toBe("m0");
    expect(requestBodies(stack.fake).at(-1)?.max_tokens).toBe(16_384);
  });
});

describe("a model's own output budget close to the Organization's quota", () => {
  beforeEach(async () => {
    stack = await startStack({ modelCataloguePath: budgetCatalogue(131_072) });
    await call(stack.service.url, "PUT", `/v1/operator/organizations/${stack.organization.organizationID}/monthly-token-limit`, { operator: operatorToken, body: { monthlyTokenLimit: 10_000 } });
  });

  it("refuses a second Turn while the first holds 16,384 tokens, and admits it beside a 4,096-token hold", async () => {
    for (const [model, second] of [
      ["fake-model", { status: "completed" }],
      ["fake-other", { status: "limit", scope: "organizationMonth" }],
    ] as const) {
      await useModel(model);
      stack.fake.set({ frameDelayMs: 150 });
      const first = stack.client.startConversation().sendMessage("Slow");
      await waitFor(async () => (await heldTokens()).length === 1);
      stack.fake.set({ frameDelayMs: 0 });
      expect(await stack.client.startConversation().sendMessage("Meanwhile")).toMatchObject(second);
      expect(await first).toMatchObject({ status: "completed" });
      await waitFor(async () => (await heldTokens()).length === 0);
    }
  });
});
