import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { FeatureExtractionPipeline } from "@huggingface/transformers";
import { embeddingDimensions, maxEmbedCharacters } from "./embedder.js";
import type { EmbedKind, Embedder } from "./embedder.js";
import manifest from "./embeddingModel.json" with { type: "json" };

export const embeddingModelID = "multilingual-e5-small";

export class EmbeddingModelUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmbeddingModelUnavailableError";
  }
}

export async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

async function isIntact(directory: string, files: Record<string, string>): Promise<boolean> {
  for (const [relative, sha256] of Object.entries(files)) {
    try {
      if ((await fileSha256(join(directory, relative))) !== sha256) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

export async function loadEmbeddingPipeline(modelDirectory: string): Promise<FeatureExtractionPipeline> {
  if (!(await isIntact(modelDirectory, manifest.files))) {
    throw new EmbeddingModelUnavailableError("the embedding model's files are missing or altered");
  }
  const { env, pipeline } = await import("@huggingface/transformers");
  env.allowRemoteModels = false;
  env.useFSCache = false;
  env.localModelPath = dirname(modelDirectory);
  return pipeline("feature-extraction", basename(modelDirectory), { dtype: "q8" });
}

function embedInput(kind: EmbedKind, text: string): string {
  return `${kind}: ${text.slice(0, maxEmbedCharacters)}`;
}

export function vectorsFrom(output: { data: unknown; dims: number[] }, count: number): Float32Array[] {
  const { data, dims } = output;
  if (!(data instanceof Float32Array) || dims.length !== 2 || dims[0] !== count || dims[1] !== embeddingDimensions || data.length !== count * embeddingDimensions) {
    throw new Error("the embedding model returned an unexpected tensor");
  }
  return Array.from({ length: count }, (_vector, index) => data.slice(index * embeddingDimensions, (index + 1) * embeddingDimensions));
}

export class OnnxEmbedder implements Embedder {
  readonly model = embeddingModelID;
  private loading: Promise<FeatureExtractionPipeline> | undefined;

  constructor(private readonly modelDirectory: string) {}

  private pipeline(): Promise<FeatureExtractionPipeline> {
    this.loading ??= loadEmbeddingPipeline(this.modelDirectory).catch((error: unknown) => {
      this.loading = undefined;
      throw error;
    });
    return this.loading;
  }

  async embed(texts: string[], kind: EmbedKind): Promise<Float32Array[]> {
    const pipe = await this.pipeline();
    const output = await pipe(
      texts.map((text) => embedInput(kind, text)),
      { pooling: "mean", normalize: true },
    );
    return vectorsFrom(output, texts.length);
  }

  async inputTokens(kind: EmbedKind): Promise<(text: string) => number> {
    const { tokenizer } = await this.pipeline();
    return (text) => tokenizer.encode(embedInput(kind, text)).length;
  }
}
