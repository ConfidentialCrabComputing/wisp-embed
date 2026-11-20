export enum EmbedKind {
  Query = "query",
  Passage = "passage",
}

export const embeddingDimensions = 384;

export const maxEmbedCharacters = 2_000;

export const maxInputTokens = 512;

export interface Embedder {
  readonly model: string;
  embed(texts: string[], kind: EmbedKind): Promise<Float32Array[]>;
  inputTokens(kind: EmbedKind): Promise<(text: string) => number>;
}
