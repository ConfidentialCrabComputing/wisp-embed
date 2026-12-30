import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, testDocument } from "../helpers/api.js";
import type { Refusal } from "../helpers/fakeProxy.js";
import { pdfOf } from "../helpers/documentFixtures.js";
import { databaseURL, fixtureCatalogue, modelRequests, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { clientTools, requestBodies, textReply, toolCallReply, transcript } from "../helpers/tools.js";
import type { ChatRequest } from "../helpers/tools.js";

let stack: Stack;
const database = new pg.Pool({ connectionString: databaseURL });
const overflow: Refusal = { status: 400, body: `{"error":{"message":"This model's maximum context length is 16384 tokens. However, your prompt contains at least 16385 input tokens."}}` };

function smallWindowCatalogue(): string {
  const fixture = fixtureCatalogue();
  const path = join(mkdtempSync(join(tmpdir(), "window-")), "catalogue.json");
  writeFileSync(path, JSON.stringify({ ...fixture, models: fixture.models.map((model) => ({ ...model, contextTokens: 16_384 })) }));
  return path;
}

beforeEach(async () => {
  stack = await startStack({ modelCataloguePath: smallWindowCatalogue() });
  await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ clientTools }) });
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

function question(index: number): string {
  return `m${index} ${"x".repeat(4_000)}`;
}

function firstQuestion(request: ChatRequest | undefined): string {
  return (transcript(request).find((message) => message.role === "user")?.content ?? "").split(" ")[0] ?? "";
}

function roundsAreWhole(request: ChatRequest | undefined): boolean {
  const messages = transcript(request);
  const asked = new Set<string>();
  const answered = new Set<string>();
  for (const message of messages) {
    for (const call of message.tool_calls ?? []) {
      asked.add(call.id);
    }
    if (message.tool_call_id !== undefined) {
      if (!asked.has(message.tool_call_id)) {
        return false;
      }
      answered.add(message.tool_call_id);
    }
  }
  return asked.size === answered.size;
}

async function storedStart(): Promise<Buffer | null> {
  const { rows } = await database.query<{ history_start: Buffer | null }>("SELECT history_start FROM conversations WHERE conversation_id = $1", [stack.conversation.conversationID]);
  return rows[0]?.history_start ?? null;
}

describe("a Conversation longer than the model's context", () => {
  it("drops its oldest half at an End User message, keeps every tool round whole, keeps that start, and still returns everything in history", async () => {
    stack.client.registerTool("getBalance", () => ({ balance: 42 }));
    stack.fake.set({
      responder: (request) => {
        const last = request.messages.at(-1);
        if (last?.role === "tool") {
          return textReply("Read it");
        }
        if (/^m\d*[05] /.test(transcript(request).filter((message) => message.role === "user").at(-1)?.content ?? "")) {
          return toolCallReply([{ callID: `call_${requestBodies(stack.fake).length}`, name: "getBalance", parts: ['{"currency":"EUR"}'] }]);
        }
        return textReply("ok");
      },
    });
    let sent = 0;
    while (firstQuestion(requestBodies(stack.fake).at(-1)) !== "m0" || sent === 0) {
      expect(await stack.conversation.sendMessage(question(sent))).toMatchObject({ status: "completed" });
      sent += 1;
      expect(sent).toBeLessThan(12);
    }
    expect(await storedStart()).toBeNull();
    while (firstQuestion(requestBodies(stack.fake).at(-1)) === "m0") {
      expect(await stack.conversation.sendMessage(question(sent))).toMatchObject({ status: "completed" });
      sent += 1;
      expect(sent).toBeLessThan(20);
    }
    const dropped = requestBodies(stack.fake).at(-1);
    const start = firstQuestion(dropped);
    expect(Number(start.slice(1))).toBeGreaterThan(1);
    expect(transcript(dropped)[0]?.role).toBe("user");
    expect(requestBodies(stack.fake).every(roundsAreWhole)).toBe(true);
    const sealed = await storedStart();
    expect(sealed).not.toBeNull();
    expect(await stack.conversation.sendMessage("short follow-up")).toMatchObject({ status: "completed" });
    expect(firstQuestion(requestBodies(stack.fake).at(-1))).toBe(start);
    expect(await storedStart()).toEqual(sealed);
    const { entries } = await stack.conversation.read();
    expect(entries.filter((entry) => entry.kind === "endUserMessage")).toHaveLength(sent + 1);
    expect(entries[0]).toMatchObject({ kind: "endUserMessage", text: question(0) });
  });

  it("retries once from a shorter history when the provider refuses it as too long, and keeps that start", async () => {
    stack.fake.set({ responder: () => textReply("ok") });
    for (let index = 0; index < 3; index += 1) {
      await stack.conversation.sendMessage(question(index));
    }
    stack.fake.set({
      responder: (request) => {
        if (firstQuestion(request) === "m0") {
          return overflow;
        }
        return textReply("fits");
      },
    });
    expect(await stack.conversation.sendMessage("one more")).toEqual({ status: "completed", text: "fits" });
    const [refused, retried] = requestBodies(stack.fake).slice(-2);
    expect([firstQuestion(refused), firstQuestion(retried) !== "m0"]).toEqual(["m0", true]);
    expect(await stack.conversation.sendMessage("and another")).toEqual({ status: "completed", text: "fits" });
    expect(firstQuestion(requestBodies(stack.fake).at(-1))).toBe(firstQuestion(retried));
  });

  it("retries within the Turn's own deadline, not a fresh one", async () => {
    await stack.close();
    stack = await startStack({ modelCataloguePath: smallWindowCatalogue(), turnMaxMs: 1_500, stallTimeoutMs: 1_200 });
    stack.fake.set({ responder: () => textReply("ok") });
    await stack.conversation.sendMessage(question(0));
    await stack.conversation.sendMessage(question(1));
    stack.fake.set({
      frameDelayMs: 150,
      responder: (request) => {
        if (firstQuestion(request) === "m0") {
          return { ...overflow, delayMs: 1_000 };
        }
        return textReply("too late");
      },
    });
    expect(await stack.conversation.sendMessage("slow")).toMatchObject({ status: "failed", reason: "modelFailed", endedBy: "service" });
    expect(modelRequests(stack.fake).filter((request) => request.body.includes("slow"))).toHaveLength(2);
  });

  it("fails as contextTooLong after a second refusal or when no shorter history is left, and never retries another 400", async () => {
    stack.fake.set({ responder: () => textReply("ok") });
    await stack.conversation.sendMessage(question(0));
    await stack.conversation.sendMessage(question(1));
    const before = modelRequests(stack.fake).length;
    stack.fake.set({ responder: () => overflow });
    expect(await stack.conversation.sendMessage("too long twice")).toEqual({ status: "failed", reason: "contextTooLong", endedBy: "service" });
    expect(modelRequests(stack.fake)).toHaveLength(before + 2);
    const fresh = stack.client.startConversation();
    expect(await fresh.sendMessage("too long alone")).toEqual({ status: "failed", reason: "contextTooLong", endedBy: "service" });
    expect(modelRequests(stack.fake)).toHaveLength(before + 3);
    stack.fake.set({ responder: () => ({ status: 400, body: '{"error":{"message":"max_tokens is too large"}}' }) });
    expect(await stack.conversation.sendMessage("bad request")).toEqual({ status: "failed", reason: "modelUnavailable", endedBy: "service" });
    expect(modelRequests(stack.fake)).toHaveLength(before + 4);
    const { entries } = await stack.conversation.read();
    expect(entries.filter((entry) => entry.kind === "turnFailed").map((entry) => entry.kind === "turnFailed" && entry.reason)).toEqual(["contextTooLong", "modelUnavailable"]);
  });

  it("fails as contextTooLong without calling the model when the current exchange alone cannot fit", async () => {
    stack.fake.set({
      responder: (request) => {
        if (request.messages.at(-1)?.role === "tool") {
          return textReply("never");
        }
        return toolCallReply([
          { callID: "a", name: "getBalance", parts: ['{"currency":"EUR"}'] },
          { callID: "b", name: "getBalance", parts: ['{"currency":"USD"}'] },
        ]);
      },
    });
    stack.client.registerTool("getBalance", () => ({ rows: "r".repeat(40_000) }));
    expect(await stack.conversation.sendMessage("Everything")).toEqual({ status: "failed", reason: "contextTooLong", endedBy: "service" });
    expect(modelRequests(stack.fake)).toHaveLength(1);
    expect((await stack.conversation.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "toolCalls", "toolResults", "turnFailed"]);
    expect(await storedStart()).toBeNull();
  });

  it("cuts a document that does not fit the context after a whole page, and gives it a third as much on the one retry after a refusal", async () => {
    const pages = Array.from({ length: 40 }, (_, index) => [`page${index + 1}`, ...Array.from({ length: 30 }, () => "y".repeat(70))].join("\n"));
    const report = await stack.conversation.prepareDocument(new Blob([Uint8Array.from(pdfOf(pages))]), "report.pdf");
    expect(report.description).toMatchObject({ pageCount: 40, readable: true });
    let calls = 0;
    stack.fake.set({
      responder: () => {
        calls += 1;
        if (calls === 1) {
          return overflow;
        }
        return textReply("read");
      },
    });
    expect(await stack.conversation.sendMessage("Summarize", { documents: [report] })).toEqual({ status: "completed", text: "read" });
    const [refused = "", retried = ""] = requestBodies(stack.fake)
      .slice(-2)
      .map((request) => transcript(request).find((message) => message.role === "user")?.content ?? "");
    expect(refused).toMatch(/--- report\.pdf: the text stops after Page \d+ \(\d+ of 40\); the rest does not fit in the model's context ---/);
    expect(refused).not.toContain("page40");
    expect(retried.length).toBeLessThan(refused.length * 0.5);
    expect(retried).toContain("the rest does not fit in the model's context");
  });

  it("cuts on the retry a document that took under half the room, so the retry does not send the refused request again", async () => {
    const notes = await stack.conversation.prepareDocument(new Blob(["word ".repeat(2_400)]), "notes.txt");
    let calls = 0;
    stack.fake.set({
      responder: () => {
        calls += 1;
        if (calls === 1) {
          return overflow;
        }
        return textReply("read");
      },
    });
    expect(await stack.conversation.sendMessage("Summarize", { documents: [notes] })).toEqual({ status: "completed", text: "read" });
    const [refused = "", retried = ""] = requestBodies(stack.fake)
      .slice(-2)
      .map((request) => transcript(request).find((message) => message.role === "user")?.content ?? "");
    expect(refused).not.toContain("the rest does not fit");
    expect(refused).toContain("word word");
    expect(retried.length).toBeLessThan(refused.length);
    expect(retried).toContain("--- notes.txt: the text stops here; the rest does not fit in the model's context ---");
  });

  it("cuts documents full of line breaks and quotes to the context, counted as the request's JSON, without failing as contextTooLong", async () => {
    const lines = (word: string) => new Blob([Array.from({ length: 30_000 }, () => `"${word}"`).join("\n")]);
    const first = await stack.conversation.prepareDocument(lines("a"), "a.txt");
    const second = await stack.conversation.prepareDocument(lines("b"), "b.txt");
    stack.fake.set({ responder: () => textReply("read") });
    expect(await stack.conversation.sendMessage("Summarize", { documents: [first, second] })).toEqual({ status: "completed", text: "read" });
    const asked = transcript(requestBodies(stack.fake).at(-1)).find((message) => message.role === "user")?.content ?? "";
    expect(asked).toContain("--- a.txt: the text stops here; the rest does not fit in the model's context ---");
    expect(asked).toContain("--- b.txt: the text stops here; the rest does not fit in the model's context ---");
  });
});
