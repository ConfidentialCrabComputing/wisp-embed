import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { StoredEntry } from "../src/conversations.js";
import { EmbedKind, embeddingDimensions, maxEmbedCharacters, maxInputTokens } from "../src/embedder.js";
import type { Embedder } from "../src/embedder.js";
import type { EntryContent } from "../src/entryCodec.js";
import type { KnowledgeCache, KnowledgePassage, KnowledgeSnapshot } from "../src/knowledgeCache.js";
import { createKnowledgeRetriever, latestMessages, maxConcurrentQueries, maxRetrievedPassages, retrievalQuery, selectPassages } from "../src/knowledgeRetrieval.js";
import { defaultEmbeddingModelDirectory } from "../src/config.js";
import { embeddedText, splitSections } from "../src/knowledgeSplit.js";
import { reduceToSections } from "../src/knowledgeText.js";
import { OnnxEmbedder } from "../src/onnxEmbedder.js";
import { dot } from "../src/relativeCutoff.js";

const fakeTokens = (text: string) => 4 + Math.ceil(text.length / 2);

function entry(sequence: number, content: EntryContent): StoredEntry {
  return { sequence, turnID: `t${sequence}`, createdAt: "2026-11-20T10:00:00.000Z", content };
}

function passage(index: number): KnowledgePassage {
  return { fileName: "help.md", headingPath: ["Help", `Section ${index}`], text: `Passage ${index}` };
}

function snapshotScoring(scores: number[]): KnowledgeSnapshot {
  const vectors = new Float32Array(scores.length * embeddingDimensions);
  for (const [index, score] of scores.entries()) {
    vectors[index * embeddingDimensions] = score;
  }
  return { revision: 1, passages: scores.map((_, index) => passage(index)), vectors };
}

const unitQuery = Float32Array.from({ length: embeddingDimensions }, (_, index) => Number(index === 0));

describe("the retrieval query", () => {
  it("takes the latest two End User messages, latest first, also on a tool results Turn", () => {
    const entries = [
      entry(1, { kind: "endUserMessage", text: "first" }),
      entry(2, { kind: "assistantMessage", text: "answer" }),
      entry(3, { kind: "endUserMessage", text: "second" }),
      entry(4, { kind: "endUserMessage", text: "third" }),
      entry(5, { kind: "toolCalls", text: "", calls: [{ callID: "c1", name: "getBalance", arguments: {} }] }),
      entry(6, { kind: "toolResults", results: [{ callID: "c1", outcome: { status: "ok", result: "1" } }] }),
    ];
    expect(latestMessages(entries)).toEqual(["third", "second"]);
    expect(latestMessages(entries.slice(0, 2))).toEqual(["first"]);
    expect(retrievalQuery(["and for refunds?", "How do I cancel?"], fakeTokens)).toBe("and for refunds?\nHow do I cancel?");
  });

  it("gives each message half of the model's input, in tokens and characters, so a long latest message never pushes out the previous one", () => {
    const query = retrievalQuery(["a".repeat(5_000), "b".repeat(5_000)], fakeTokens);
    const [latest = "", previous = ""] = query.split("\n");
    expect(latest.length).toBeGreaterThan(200);
    expect(previous.length).toBe(latest.length);
    expect(fakeTokens(query)).toBeLessThanOrEqual(maxInputTokens);
    expect(query.length).toBeLessThanOrEqual(maxEmbedCharacters);
    const short = retrievalQuery(["short", "c".repeat(5_000)], fakeTokens);
    expect(short.startsWith("short\nccc")).toBe(true);
    expect(fakeTokens(short)).toBeLessThanOrEqual(maxInputTokens);
  });

  it("stays within 512 tokens and 2,000 characters on the real tokenizer, in any script", { timeout: 60_000 }, async () => {
    const measure = await new OnnxEmbedder(defaultEmbeddingModelDirectory).inputTokens(EmbedKind.Query);
    for (const pair of [
      ["退款政策是什么？".repeat(300), "どうやって解約しますか".repeat(300)],
      ["😀🎉".repeat(900), "x".repeat(4_000)],
      ["Comment annuler mon abonnement ? ".repeat(100), "and for refunds? ".repeat(200)],
    ]) {
      const query = retrievalQuery(pair, measure);
      expect(measure(query)).toBeLessThanOrEqual(maxInputTokens);
      expect(query.length).toBeLessThanOrEqual(maxEmbedCharacters);
      expect(query.split("\n")).toHaveLength(2);
    }
  });
});

describe("passage selection", () => {
  it("keeps passages within 0.05 of the best, above the floor, best first", () => {
    expect(selectPassages(unitQuery, snapshotScoring([0.9, 0.95, 0.93, 0.89, 0.97, 0.5]), 0.82).map((found) => found.text)).toEqual(["Passage 4", "Passage 1", "Passage 2"]);
    expect(selectPassages(unitQuery, snapshotScoring([0.81, 0.8]), 0.82)).toEqual([]);
    expect(selectPassages(unitQuery, snapshotScoring([0, -0.3]), -1)).toEqual([]);
    expect(selectPassages(unitQuery, snapshotScoring(Array.from({ length: 15 }, () => 0.95)), 0.82)).toHaveLength(maxRetrievedPassages);
  });
});

describe("the retriever", () => {
  function fakes(snapshot: KnowledgeSnapshot) {
    const cache: KnowledgeCache = { read: vi.fn(async () => snapshot) };
    const embedder: Embedder = { model: "fake", embed: vi.fn(async (texts: string[]) => texts.map(() => unitQuery)), inputTokens: vi.fn(async () => fakeTokens) };
    return { cache, embedder, retriever: createKnowledgeRetriever(cache, embedder, 0.82) };
  }

  it("embeds the query once and selects from the cached passages", async () => {
    const { cache, embedder, retriever } = fakes(snapshotScoring([0.95, 0.5]));
    const entries = [entry(1, { kind: "endUserMessage", text: "How do I cancel?" })];
    expect((await retriever.retrieve("o1", "a1", 3, entries, Number.POSITIVE_INFINITY)).map((found) => found.text)).toEqual(["Passage 0"]);
    expect(cache.read).toHaveBeenCalledWith("o1", "a1", 3);
    expect(embedder.embed).toHaveBeenCalledTimes(1);
    expect(embedder.embed).toHaveBeenCalledWith(["How do I cancel?"], EmbedKind.Query);
  });

  it("never loads a Knowledge Base that never changed, and never embeds without passages or query text", async () => {
    const empty = fakes({ revision: 2, passages: [], vectors: new Float32Array(0) });
    const entries = [entry(1, { kind: "endUserMessage", text: "Hello" })];
    expect(await empty.retriever.retrieve("o1", "a1", 0, entries, Number.POSITIVE_INFINITY)).toEqual([]);
    expect(empty.cache.read).not.toHaveBeenCalled();
    expect(await empty.retriever.retrieve("o1", "a1", 2, entries, Number.POSITIVE_INFINITY)).toEqual([]);
    expect(empty.embedder.embed).not.toHaveBeenCalled();
    const blank = fakes(snapshotScoring([0.95]));
    expect(await blank.retriever.retrieve("o1", "a1", 1, [entry(1, { kind: "endUserMessage", text: "  " })], Number.POSITIVE_INFINITY)).toEqual([]);
    expect(blank.embedder.embed).not.toHaveBeenCalled();
  });
});

describe("query embeddings across Turns", () => {
  it("loads and embeds for at most four Turns at once, and gives a waiting Turn nothing at its deadline, before any slot frees", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const embed = vi.fn(async (texts: string[]) => {
      await gate;
      return texts.map(() => unitQuery);
    });
    const read = vi.fn(async () => snapshotScoring([0.95]));
    const retriever = createKnowledgeRetriever({ read }, { model: "fake", embed, inputTokens: async () => fakeTokens }, 0.82);
    const entries = [entry(1, { kind: "endUserMessage", text: "How do I cancel?" })];
    const waiting = Array.from({ length: maxConcurrentQueries + 1 }, () => retriever.retrieve("o1", "a1", 1, entries, Number.POSITIVE_INFINITY));
    const expired = retriever.retrieve("o1", "a1", 1, entries, performance.now() + 20);
    await vi.waitFor(() => expect(embed).toHaveBeenCalledTimes(maxConcurrentQueries));
    expect(await expired).toEqual([]);
    expect(read).toHaveBeenCalledTimes(maxConcurrentQueries);
    expect(embed).toHaveBeenCalledTimes(maxConcurrentQueries);
    release();
    expect((await Promise.all(waiting)).map((found) => found.length)).toEqual(Array.from({ length: maxConcurrentQueries + 1 }, () => 1));
    expect(embed).toHaveBeenCalledTimes(maxConcurrentQueries + 1);
  });
});

describe("a Turn waiting for a retrieval slot", () => {
  it("is not given up before its deadline on the monotonic clock, even when its timer fires early", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const retriever = createKnowledgeRetriever(
      { read: async () => snapshotScoring([0.95]) },
      {
        model: "fake",
        embed: async (texts: string[]) => {
          await gate;
          return texts.map(() => unitQuery);
        },
        inputTokens: async () => fakeTokens,
      },
      0.82,
    );
    const entries = [entry(1, { kind: "endUserMessage", text: "How do I cancel?" })];
    const busy = Array.from({ length: maxConcurrentQueries }, () => retriever.retrieve("o1", "a1", 1, entries, Number.POSITIVE_INFINITY));
    let clock = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      let settled = false;
      const waiting = retriever.retrieve("o1", "a1", 1, entries, clock + 20).then((found) => {
        settled = true;
        return found;
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(settled).toBe(false);
      clock += 20;
      expect(await waiting).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      release();
      await Promise.all(busy);
    }
  });
});

describe("a Turn whose Knowledge Base load uses up its deadline", () => {
  it("starts no inference", async () => {
    let clock = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const embed = vi.fn(async (texts: string[]) => texts.map(() => unitQuery));
    const read = async () => {
      clock += 100;
      return snapshotScoring([0.95]);
    };
    try {
      const retriever = createKnowledgeRetriever({ read }, { model: "fake", embed, inputTokens: async () => fakeTokens }, 0.82);
      expect(await retriever.retrieve("o1", "a1", 1, [entry(1, { kind: "endUserMessage", text: "How do I cancel?" })], clock + 50)).toEqual([]);
      expect(embed).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("the score floor on the pinned model", () => {
  it("keeps related questions of the committed help center above 0.82, and below it unrelated ones, wrong best passages and the cross-language or terse questions it gives up", { timeout: 120_000 }, async () => {
    const embedder = new OnnxEmbedder(defaultEmbeddingModelDirectory);
    const helpCenter = readFileSync(new URL("./fixtures/knowledge/help-center.md", import.meta.url), "utf8");
    const budget = { measure: await embedder.inputTokens(EmbedKind.Passage), maxTokens: maxInputTokens, maxCharacters: maxEmbedCharacters, targetWords: 300 };
    const passages = await splitSections(reduceToSections("text/markdown", helpCenter), budget);
    const vectors = await embedder.embed(passages.map(embeddedText), EmbedKind.Passage);
    const measure = await embedder.inputTokens(EmbedKind.Query);
    const best = async (messages: string[]) => {
      const [query = new Float32Array(embeddingDimensions)] = await embedder.embed([retrievalQuery(messages, measure)], EmbedKind.Query);
      const scores = vectors.map((vector) => dot(query, vector));
      const score = Math.max(...scores);
      return { score, section: passages[scores.indexOf(score)]?.headingPath.at(-1) };
    };
    const related = [
      ["How do I cancel a subscription?"],
      ["and for refunds?", "How do I cancel a subscription?"],
      ["How do I create an API key?"],
      ["and how do I change it later?", "How do I create an API key?"],
      ["How long does shipping take?"],
      ["Combien de temps prend la livraison en Europe ?"],
      ["I want to delete my account"],
      ["¿Cómo cancelo mi suscripción?"],
      ["cancel sub"],
    ];
    // The quantized model scores these on either side of the floor depending on the processor (arm64 or x86-64), so only the passage is asserted.
    const scoredNearFloor: [string, string][] = [
      ["如何取消订阅？", "Cancelling a subscription"],
      ["Comment annuler mon abonnement ?", "Cancelling a subscription"],
    ];
    const rightPassageGivenUp: [string, string][] = [
      ["where's my order", "Shipping"],
      ["サブスクリプションを解約するには？", "Cancelling a subscription"],
    ];
    const wrongPassageAboveEighty: [string, string][] = [
      ["Как отменить подписку?", "Account deletion"],
      ["I can't log in", "Account deletion"],
      ["Can you help me?", "Requesting a refund"],
    ];
    const unrelated = [
      ["Hello!"],
      ["Recommend a good pizza recipe."],
      ["What is the capital of Australia?", "Recommend a good pizza recipe."],
      ["What's the weather like in Paris today?"],
      ["Tell me a joke about cats.", "What's the weather like in Paris today?"],
      ["Who won the 2018 football World Cup?"],
    ];
    for (const messages of related) {
      expect((await best(messages)).score, messages[0]).toBeGreaterThanOrEqual(0.84);
    }
    for (const [question, expected] of scoredNearFloor) {
      expect((await best([question])).section, question).toBe(expected);
    }
    for (const messages of unrelated) {
      expect((await best(messages)).score, messages[0]).toBeLessThanOrEqual(0.8);
    }
    for (const [question, expected] of rightPassageGivenUp) {
      const { score, section } = await best([question]);
      expect([score < 0.82, section], question).toEqual([true, expected]);
    }
    for (const [question, expected] of wrongPassageAboveEighty) {
      const { score, section } = await best([question]);
      expect([score > 0.8 && score < 0.82, section], question).toEqual([true, expected]);
    }
  });
});
