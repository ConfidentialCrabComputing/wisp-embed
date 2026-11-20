import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { embeddingDimensions } from "../src/embedder.js";
import { openContent, openFileIndex, openMetadata, sealContent, sealIndex, sealMetadata } from "../src/knowledgeStore.js";
import { embeddingModelID } from "../src/onnxEmbedder.js";
import { createKeyring } from "../src/rootKey.js";
import { open, StoredDataIntegrityError } from "../src/sealedBox.js";
import { knowledgeVectorsData } from "../src/recordData.js";

const keyring = createKeyring(randomBytes(32));
const model = embeddingModelID;

function context() {
  return { organizationID: randomUUID(), assistantID: randomUUID(), fileID: randomUUID() };
}

function vector(seed: number): Float32Array {
  return Float32Array.from({ length: embeddingDimensions }, (_, index) => Math.sin(seed + index) / 3);
}

const index = {
  passages: [
    { headingPath: ["Billing"], text: "Pay monthly." },
    { headingPath: [], text: "Refunds within 30 days." },
  ],
  vectors: [vector(1), vector(2)],
};

describe("sealing a Knowledge Base file", () => {
  it("opens the metadata, content, passages and vectors only under the same file", () => {
    const file = context();
    const metadata = sealMetadata(keyring, file, { name: "billing.md", mediaType: "text/markdown" });
    const content = sealContent(keyring, file, "# Billing\n\nPay monthly.");
    const sealed = sealIndex(keyring, file, model, index);
    expect(openMetadata(keyring, file, metadata)).toEqual({ name: "billing.md", mediaType: "text/markdown" });
    expect(openContent(keyring, file, content)).toBe("# Billing\n\nPay monthly.");
    expect(openFileIndex(keyring, file, { ...sealed, passageCount: 2 }, model)).toEqual(index);
    const elsewhere = [{ ...file, fileID: randomUUID() }, { ...file, assistantID: randomUUID() }, { ...file, organizationID: randomUUID() }];
    for (const other of elsewhere) {
      expect(() => openMetadata(keyring, other, metadata)).toThrow(StoredDataIntegrityError);
      expect(() => openContent(keyring, other, content)).toThrow(StoredDataIntegrityError);
      expect(() => openFileIndex(keyring, other, { ...sealed, passageCount: 2 }, model)).toThrow(StoredDataIntegrityError);
    }
  });

  it("stores vectors as little-endian Float32, passage after passage", () => {
    const file = context();
    const sealed = sealIndex(keyring, file, model, index);
    const bytes = open(keyring.organizationKey(file.organizationID), sealed.vectors, knowledgeVectorsData(file));
    expect(bytes).toHaveLength(2 * embeddingDimensions * 4);
    expect(bytes.readFloatLE(0)).toBe(index.vectors[0]?.[0]);
    expect(bytes.readFloatLE(embeddingDimensions * 4 + 8)).toBe(index.vectors[1]?.[2]);
  });

  it("refuses passages and vectors swapped, a passage count that does not match, or another model", () => {
    const file = context();
    const sealed = sealIndex(keyring, file, model, index);
    const refused = [
      { passages: sealed.vectors, vectors: sealed.passages, passageCount: 2 },
      { ...sealed, passageCount: 1 },
      { ...sealed, passageCount: 3 },
    ];
    for (const stored of refused) {
      expect(() => openFileIndex(keyring, file, stored, model)).toThrow(StoredDataIntegrityError);
    }
    expect(() => openFileIndex(keyring, file, { ...sealed, passageCount: 2 }, "another-model")).toThrow(StoredDataIntegrityError);
    const fewer = sealIndex(keyring, file, model, { passages: index.passages.slice(0, 1), vectors: index.vectors.slice(0, 1) });
    expect(() => openFileIndex(keyring, file, { passages: sealed.passages, vectors: fewer.vectors, passageCount: 2 }, model)).toThrow(StoredDataIntegrityError);
  });

  it("refuses to seal a passage without its vector or a vector of the wrong size", () => {
    const file = context();
    expect(() => sealIndex(keyring, file, model, { passages: index.passages, vectors: index.vectors.slice(0, 1) })).toThrow("every passage needs one embedding");
    expect(() => sealIndex(keyring, file, model, { passages: index.passages.slice(0, 1), vectors: [new Float32Array(3)] })).toThrow("wrong number of dimensions");
  });
});
