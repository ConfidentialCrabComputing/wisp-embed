import { EmbedKind, maxEmbedCharacters, maxInputTokens } from "./embedder.js";
import type { Embedder } from "./embedder.js";
import { embeddedText, splitSections } from "./knowledgeSplit.js";
import type { Passage } from "./knowledgeSplit.js";
import { reduceToSections } from "./knowledgeText.js";
import type { KnowledgeMediaType } from "./knowledgeText.js";

export interface FileToProcess {
  mediaType: KnowledgeMediaType;
  content: string;
  allowance: number;
}

export interface ProcessedFile {
  passages: Passage[];
  vectors: Float32Array[];
}

export interface FileProcessor {
  readonly model: string;
  process: (file: FileToProcess) => Promise<ProcessedFile>;
  close: () => void;
}

const embeddingBatch = 16;

const targetWords = 300;

/*
 * Reduces, splits and embeds one file in this process, in batches of
 * embeddingBatch awaited one by one. It rejects a file that cannot be
 * processed or would pass its passage allowance, and once closed it starts
 * no further batch. progress is called once the model is ready, after the
 * split and after each batch.
 */
export function embeddingProcessor(embedder: Embedder, progress: () => void = () => undefined): FileProcessor {
  let closed = false;
  return {
    model: embedder.model,
    process: async ({ mediaType, content, allowance }) => {
      const measure = await embedder.inputTokens(EmbedKind.Passage);
      progress();
      const passages = await splitSections(reduceToSections(mediaType, content), { measure, maxTokens: maxInputTokens, maxCharacters: maxEmbedCharacters, targetWords }, allowance);
      if (passages.length > allowance) {
        throw new RangeError("The file passes its passage allowance");
      }
      progress();
      const vectors: Float32Array[] = [];
      for (let start = 0; start < passages.length; start += embeddingBatch) {
        if (closed) {
          throw new Error("The processor is closed");
        }
        vectors.push(...(await embedder.embed(passages.slice(start, start + embeddingBatch).map(embeddedText), EmbedKind.Passage)));
        progress();
      }
      return { passages, vectors };
    },
    close: () => {
      closed = true;
    },
  };
}
