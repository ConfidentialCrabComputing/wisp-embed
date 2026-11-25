import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { defaultEmbeddingModelDirectory } from "../src/config.js";
import { EmbedKind, embeddingDimensions, maxEmbedCharacters, maxInputTokens } from "../src/embedder.js";
import { embeddedText, splitSections } from "../src/knowledgeSplit.js";
import { reduceToSections } from "../src/knowledgeText.js";
import { EmbeddingModelUnavailableError, OnnxEmbedder, embeddingModelID, loadEmbeddingPipeline, vectorsFrom } from "../src/onnxEmbedder.js";
import manifest from "../src/embeddingModel.json" with { type: "json" };

const embedder = new OnnxEmbedder(defaultEmbeddingModelDirectory);
const scratch = mkdtempSync(join(tmpdir(), "wisp-embedding-"));

function dot(left: Float32Array, right: Float32Array): number {
  return left.reduce((sum, value, index) => sum + value * (right[index] ?? 0), 0);
}

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("the pinned embedding model", () => {
  it("embeds passages and queries as normalized 384-dimension vectors, the query and passage prefixes apart", { timeout: 60_000 }, async () => {
    expect(embedder.model).toBe(embeddingModelID);
    const [refund, unrelated] = await embedder.embed(["Customers can get a refund within thirty days.", "The office plant needs water on Mondays."], EmbedKind.Passage);
    const [query] = await embedder.embed(["Возврат денег возможен в течение тридцати дней?"], EmbedKind.Query);
    const [samePassage] = await embedder.embed(["Возврат денег возможен в течение тридцати дней?"], EmbedKind.Passage);
    for (const vector of [refund, unrelated, query]) {
      expect(vector).toHaveLength(embeddingDimensions);
      expect(Math.sqrt(dot(vector as Float32Array, vector as Float32Array))).toBeCloseTo(1, 3);
    }
    expect(dot(query as Float32Array, refund as Float32Array)).toBeGreaterThan(dot(query as Float32Array, unrelated as Float32Array));
    expect(dot(query as Float32Array, samePassage as Float32Array)).toBeLessThan(0.999);
    expect((await import("@huggingface/transformers")).env.useFSCache).toBe(false);
  });

  it("counts the tokens of exactly what it embeds, prefix and cut included", { timeout: 60_000 }, async () => {
    const count = await embedder.inputTokens(EmbedKind.Passage);
    expect(count("hello world")).toBeGreaterThan(count(""));
    expect(count("x".repeat(maxEmbedCharacters + 500))).toBe(count("x".repeat(maxEmbedCharacters)));
  });

  it("keeps every passage of a long multilingual file within 512 real tokens and 2,000 characters", { timeout: 120_000 }, async () => {
    const measure = await embedder.inputTokens(EmbedKind.Passage);
    const paragraph = (index: number) => `Paragraph ${index}: ${"The refund policy allows returns within thirty days of purchase. ".repeat(3)}Политика возврата. 退货政策允许三十天内退货。`;
    const markdown = [`# ${"Billing ".repeat(40)}`, ...Array.from({ length: 40 }, (_, index) => paragraph(index)), `## Unbroken`, "x".repeat(6_000), "退".repeat(3_000)].join("\n\n");
    const passages = await splitSections(reduceToSections("text/markdown", markdown), { measure, maxTokens: maxInputTokens, maxCharacters: maxEmbedCharacters, targetWords: 300 });
    expect(passages.length).toBeGreaterThan(5);
    for (const passage of passages) {
      const text = embeddedText(passage);
      expect(text.length).toBeLessThanOrEqual(maxEmbedCharacters);
      expect(measure(text)).toBeLessThanOrEqual(maxInputTokens);
    }
  });

  it("takes one vector per text from the model's tensor, and refuses any other shape", async () => {
    const data = Float32Array.from({ length: 2 * embeddingDimensions }, (_, index) => index);
    expect(vectorsFrom({ data, dims: [2, embeddingDimensions] }, 2).map((vector) => vector[0])).toEqual([0, embeddingDimensions]);
    const refused = [
      { data, dims: [1, embeddingDimensions] },
      { data, dims: [2, embeddingDimensions, 1] },
      { data: data.slice(0, embeddingDimensions), dims: [2, embeddingDimensions] },
      { data: Array.from(data), dims: [2, embeddingDimensions] },
      { data, dims: [2, 2 * embeddingDimensions] },
    ];
    for (const output of refused) {
      expect(() => vectorsFrom(output, 2)).toThrow("unexpected tensor");
    }
  });

  it("refuses a directory whose files are missing or altered, with remote models disabled, and tries again on the next call", { timeout: 60_000 }, async () => {
    const altered = join(scratch, "altered");
    cpSync(defaultEmbeddingModelDirectory, altered, { recursive: true });
    writeFileSync(join(altered, "config.json"), "{}");
    await expect(loadEmbeddingPipeline(altered)).rejects.toThrow(EmbeddingModelUnavailableError);
    await expect(loadEmbeddingPipeline(join(scratch, "missing"))).rejects.toThrow(EmbeddingModelUnavailableError);
    const missing = new OnnxEmbedder(join(scratch, "later"));
    await expect(missing.embed(["text"], EmbedKind.Passage)).rejects.toThrow(EmbeddingModelUnavailableError);
    cpSync(defaultEmbeddingModelDirectory, join(scratch, "later"), { recursive: true });
    await expect(missing.embed(["text"], EmbedKind.Passage)).resolves.toHaveLength(1);
    const { env } = await import("@huggingface/transformers");
    expect(env.allowRemoteModels).toBe(false);
    expect(Object.keys(manifest.files)).toContain("onnx/model_quantized.onnx");
  });
});
