import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { defaultEmbeddingModelDirectory } from "../../src/config.js";
import manifest from "../../src/embeddingModel.json" with { type: "json" };
import { referenceReserveTokens } from "../../src/knowledgeRetrieval.js";
import { cancelling, helpCenter, uploadKnowledge } from "../helpers/knowledge.js";
import type { Refusal } from "../helpers/fakeProxy.js";
import { createConversationFor, databaseURL, fixtureCatalogue, modelRequests, serviceConfig, startStack, startTestService, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { requestBodies, tailBlock, textReply } from "../helpers/tools.js";

const overflow: Refusal = { status: 400, body: `{"error":{"message":"This model's maximum context length is 16384 tokens. However, your prompt contains at least 20000 tokens.","type":"invalid_request_error"}}` };
let stack: Stack;
let database: pg.Pool;

beforeAll(() => {
  database = new pg.Pool({ connectionString: databaseURL, max: 2 });
});

afterAll(async () => {
  await database.end();
});

afterEach(async () => {
  await stack.close();
});

async function fileRows(): Promise<{ file_id: string; passages: Buffer; vectors: Buffer }[]> {
  return (await database.query("SELECT file_id, passages, vectors FROM knowledge_files WHERE assistant_id = $1 ORDER BY file_id", [stack.assistant.assistantID])).rows;
}

async function raiseRevision(): Promise<void> {
  await database.query("UPDATE assistants SET knowledge_revision = knowledge_revision + 1 WHERE assistant_id = $1", [stack.assistant.assistantID]);
}

function alteredModel(): string {
  const directory = join(mkdtempSync(join(tmpdir(), "altered-model-")), "multilingual-e5-small");
  for (const relative of Object.keys(manifest.files)) {
    const target = join(directory, relative);
    mkdirSync(dirname(target), { recursive: true });
    if (relative === "tokenizer_config.json") {
      writeFileSync(target, `${readFileSync(join(defaultEmbeddingModelDirectory, relative), "utf8")} `);
    } else {
      symlinkSync(join(defaultEmbeddingModelDirectory, relative), target);
    }
  }
  return directory;
}

function flipped(bytes: Buffer): Buffer {
  const copy = Buffer.from(bytes);
  copy.writeUInt8(copy.readUInt8(copy.length - 1) ^ 1, copy.length - 1);
  return copy;
}

describe("Knowledge Base retrieval failures", () => {
  it("fails the Turn knowledgeBaseUnavailable without calling the model when the model files are missing or altered, stores it and frees the Conversation", { timeout: 120_000 }, async () => {
    stack = await startStack();
    await uploadKnowledge(stack, "help-center.md", helpCenter);
    for (const embeddingModelDirectory of [join(tmpdir(), "wisp-embed-missing-model"), alteredModel()]) {
      const broken = await startTestService(serviceConfig(stack.fake, { embeddingModelDirectory }));
      const { client, conversation } = await createConversationFor(broken.url, stack.key, stack.assistant.assistantID);
      try {
        expect(await conversation.sendMessage("How do I cancel a subscription?")).toEqual({ status: "failed", reason: "knowledgeBaseUnavailable", endedBy: "service" });
        expect(await conversation.sendMessage("and for refunds?")).toEqual({ status: "failed", reason: "knowledgeBaseUnavailable", endedBy: "service" });
        expect((await conversation.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "turnFailed", "endUserMessage", "turnFailed"]);
      } finally {
        client.close();
        await broken.close();
      }
    }
    expect(modelRequests(stack.fake)).toHaveLength(0);
  });

  it("fails contextTooLong without retrieving when the request cannot fit even without passages", { timeout: 120_000 }, async () => {
    stack = await startStack();
    await uploadKnowledge(stack, "help-center.md", helpCenter);
    const fixture = fixtureCatalogue();
    const cataloguePath = join(mkdtempSync(join(tmpdir(), "tiny-window-")), "catalogue.json");
    writeFileSync(cataloguePath, JSON.stringify({ ...fixture, outputTokens: 16_000, models: fixture.models.map((model) => ({ ...model, contextTokens: 16_384 })) }));
    const tiny = await startTestService(serviceConfig(stack.fake, { modelCataloguePath: cataloguePath, embeddingModelDirectory: join(tmpdir(), "wisp-embed-missing-model") }));
    const { client, conversation } = await createConversationFor(tiny.url, stack.key, stack.assistant.assistantID);
    try {
      expect(await conversation.sendMessage("How do I cancel a subscription?")).toEqual({ status: "failed", reason: "contextTooLong", endedBy: "service" });
    } finally {
      client.close();
      await tiny.close();
    }
    expect(modelRequests(stack.fake)).toHaveLength(0);
  });

  it("fails the Turn knowledgeBaseUnavailable on tampered or moved passages and vectors, and answers again once they are restored", { timeout: 120_000 }, async () => {
    stack = await startStack();
    await uploadKnowledge(stack, "help-center.md", helpCenter);
    await uploadKnowledge(stack, "shipping.md", "# Shipping\n\nOrders ship within two business days.");
    const [first, second] = await fileRows();
    if (!first || !second) {
      throw new Error("two indexed files expected");
    }
    const tamper = async (column: "passages" | "vectors", value: Buffer) => {
      await database.query(`UPDATE knowledge_files SET ${column} = $1 WHERE file_id = $2`, [value, first.file_id]);
      await raiseRevision();
    };
    await tamper("passages", flipped(first.passages));
    expect(await stack.conversation.sendMessage("How do I cancel a subscription?")).toEqual({ status: "failed", reason: "knowledgeBaseUnavailable", endedBy: "service" });
    await tamper("passages", first.passages);
    await tamper("passages", second.passages);
    expect(await stack.conversation.sendMessage("How do I cancel a subscription?")).toEqual({ status: "failed", reason: "knowledgeBaseUnavailable", endedBy: "service" });
    await tamper("passages", first.passages);
    await tamper("vectors", flipped(first.vectors));
    expect(await stack.conversation.sendMessage("How do I cancel a subscription?")).toEqual({ status: "failed", reason: "knowledgeBaseUnavailable", endedBy: "service" });
    await tamper("vectors", second.vectors);
    expect(await stack.conversation.sendMessage("How do I cancel a subscription?")).toEqual({ status: "failed", reason: "knowledgeBaseUnavailable", endedBy: "service" });
    await tamper("vectors", first.vectors);
    expect(await stack.conversation.sendMessage("How do I cancel a subscription?")).toEqual({ status: "completed", text: expect.any(String) });
    expect(requestBodies(stack.fake).map(tailBlock)).toHaveLength(1);
  });

  it("calls no model when retrieval uses up the Turn's deadline", { timeout: 120_000 }, async () => {
    stack = await startStack({ turnMaxMs: 1 });
    await uploadKnowledge(stack, "help-center.md", helpCenter);
    expect(await stack.conversation.sendMessage("How do I cancel a subscription?")).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "turnDeadline" });
    expect(modelRequests(stack.fake)).toHaveLength(0);
  });

  it("starts no retry POST once the Turn's deadline has passed on the monotonic clock, even before its timer fires", { timeout: 120_000 }, async () => {
    stack = await startStack();
    await uploadKnowledge(stack, "help-center.md", helpCenter);
    const realNow = performance.now.bind(performance);
    let skew = 0;
    vi.spyOn(performance, "now").mockImplementation(() => realNow() + skew);
    stack.fake.set({
      responder: () => {
        skew = 3_600_000;
        return overflow;
      },
    });
    try {
      expect(await stack.conversation.sendMessage("How do I create an API key?")).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "turnDeadline" });
    } finally {
      vi.restoreAllMocks();
    }
    expect(modelRequests(stack.fake)).toHaveLength(1);
  });

  it("retries a context overflow with half of the passages when no history is left to drop", { timeout: 120_000 }, async () => {
    stack = await startStack();
    await uploadKnowledge(stack, "help-center.md", helpCenter);
    let calls = 0;
    stack.fake.set({
      responder: () => {
        calls += 1;
        if (calls === 1) {
          return overflow;
        }
        return textReply("Use Settings, then Developers.");
      },
    });
    expect(await stack.conversation.sendMessage("How do I create an API key?")).toEqual({ status: "completed", text: "Use Settings, then Developers." });
    const [refused = "", retried = ""] = requestBodies(stack.fake).map(tailBlock);
    expect(refused).toContain("[2] help-center.md");
    expect(retried).toContain("[1] help-center.md > Help Center > API keys > Creating an API key");
    expect(retried).not.toContain("[2]");
  });

  it("holds the largest reference block for an Assistant with a Knowledge Base until the Turn settles", { timeout: 120_000 }, async () => {
    stack = await startStack();
    const holds = async () => (await database.query<{ tokens: number }>("SELECT tokens FROM usage_holds WHERE assistant_id = $1", [stack.assistant.assistantID])).rows.map((row) => row.tokens);
    const heldDuring = async (text: string): Promise<number> => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      stack.fake.set({
        responder: async () => {
          await gate;
          return textReply("ok");
        },
      });
      const pending = stack.conversation.sendMessage(text);
      await waitFor(async () => (await holds()).some((tokens) => tokens > 4_096), 500);
      const tokens = Math.max(...(await holds()));
      release();
      await pending;
      return tokens;
    };
    const without = await heldDuring("Hello!");
    await uploadKnowledge(stack, "help-center.md", helpCenter);
    const withKnowledge = await heldDuring("How do I cancel a subscription?");
    expect(without).toBeLessThan(referenceReserveTokens);
    expect(withKnowledge - without).toBeGreaterThanOrEqual(referenceReserveTokens - 100);
    expect(requestBodies(stack.fake).map(tailBlock)[1]).toContain(cancelling);
  });
});
