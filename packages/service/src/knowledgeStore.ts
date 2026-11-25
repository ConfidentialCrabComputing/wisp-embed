import { z } from "zod";
import { embeddingDimensions } from "./embedder.js";
import type { Passage } from "./knowledgeSplit.js";
import { knowledgeMediaTypes } from "./knowledgeText.js";
import type { KnowledgeMediaType } from "./knowledgeText.js";
import { knowledgeContentData, knowledgeMetadataData, knowledgePassagesData, knowledgeVectorsData } from "./recordData.js";
import type { Keyring } from "./rootKey.js";
import { open, openJSON, openText, seal, sealJSON, sealText, StoredDataIntegrityError } from "./sealedBox.js";

export interface KnowledgeFileContext {
  organizationID: string;
  assistantID: string;
  fileID: string;
}

export interface KnowledgeMetadata {
  name: string;
  mediaType: KnowledgeMediaType;
}

export interface FileIndex {
  passages: Passage[];
  vectors: Float32Array[];
}

export interface StoredIndex {
  passages: Buffer;
  vectors: Buffer;
  passageCount: number;
}

const metadataSchema = z.strictObject({ name: z.string().min(1), mediaType: z.enum(knowledgeMediaTypes) });

const passagesSchema = z.strictObject({
  model: z.string().min(1),
  passages: z.array(z.strictObject({ headingPath: z.array(z.string()), text: z.string() })),
});

const floatBytes = 4;

function organizationKeyOf(keyring: Keyring, context: KnowledgeFileContext): Buffer {
  return keyring.organizationKey(context.organizationID);
}

export function sealMetadata(keyring: Keyring, context: KnowledgeFileContext, metadata: KnowledgeMetadata): Buffer {
  return sealJSON(organizationKeyOf(keyring, context), metadata, knowledgeMetadataData(context));
}

export function openMetadata(keyring: Keyring, context: KnowledgeFileContext, sealed: Buffer): KnowledgeMetadata {
  return openJSON(organizationKeyOf(keyring, context), sealed, knowledgeMetadataData(context), metadataSchema);
}

export function sealContent(keyring: Keyring, context: KnowledgeFileContext, content: string): Buffer {
  return sealText(organizationKeyOf(keyring, context), content, knowledgeContentData(context));
}

export function openContent(keyring: Keyring, context: KnowledgeFileContext, sealed: Buffer): string {
  return openText(organizationKeyOf(keyring, context), sealed, knowledgeContentData(context));
}

function encodeVectors(vectors: Float32Array[]): Buffer {
  const bytes = Buffer.alloc(vectors.length * embeddingDimensions * floatBytes);
  vectors.forEach((vector, row) => {
    if (vector.length !== embeddingDimensions) {
      throw new Error("an embedding has the wrong number of dimensions");
    }
    vector.forEach((value, column) => bytes.writeFloatLE(value, (row * embeddingDimensions + column) * floatBytes));
  });
  return bytes;
}

function decodeVectors(bytes: Buffer, count: number): Float32Array[] {
  if (bytes.length !== count * embeddingDimensions * floatBytes) {
    throw new StoredDataIntegrityError();
  }
  return Array.from({ length: count }, (_row, row) =>
    Float32Array.from({ length: embeddingDimensions }, (_column, column) => bytes.readFloatLE((row * embeddingDimensions + column) * floatBytes)),
  );
}

export function sealIndex(keyring: Keyring, context: KnowledgeFileContext, model: string, index: FileIndex): Omit<StoredIndex, "passageCount"> {
  if (index.passages.length !== index.vectors.length) {
    throw new Error("every passage needs one embedding");
  }
  return {
    passages: sealJSON(organizationKeyOf(keyring, context), { model, passages: index.passages }, knowledgePassagesData(context)),
    vectors: seal(organizationKeyOf(keyring, context), encodeVectors(index.vectors), knowledgeVectorsData(context)),
  };
}

export function openFileIndex(keyring: Keyring, context: KnowledgeFileContext, stored: StoredIndex, model: string): FileIndex {
  const opened = openJSON(organizationKeyOf(keyring, context), stored.passages, knowledgePassagesData(context), passagesSchema);
  if (opened.model !== model || opened.passages.length !== stored.passageCount) {
    throw new StoredDataIntegrityError();
  }
  const vectors = decodeVectors(open(organizationKeyOf(keyring, context), stored.vectors, knowledgeVectorsData(context)), opened.passages.length);
  return { passages: opened.passages, vectors };
}
