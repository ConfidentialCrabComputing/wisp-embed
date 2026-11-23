import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultEmbeddingModelDirectory } from "../../src/config.js";
import { EmbedKind } from "../../src/embedder.js";
import { openContent, openFileIndex } from "../../src/knowledgeStore.js";
import type { StoredIndex } from "../../src/knowledgeStore.js";
import { embeddingModelID, OnnxEmbedder } from "../../src/onnxEmbedder.js";
import { createKeyring } from "../../src/rootKey.js";
import type { RunningService } from "../../src/service.js";
import { StoredDataIntegrityError } from "../../src/sealedBox.js";
import { call, createTestAssistant, createTestOrganization } from "../helpers/api.js";
import { startFakeProxy } from "../helpers/fakeProxy.js";
import type { FakeProxy } from "../helpers/fakeProxy.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { recordQueries, sweep } from "../helpers/storage.js";
import { rootKey, serviceConfig, startTestService, waitFor } from "../helpers/stack.js";

const fresh = isolatedDatabase("wisp_embed_knowledge_storage");
const keyring = createKeyring(rootKey);
const markers = { name: "FileNameMarker-7d21", content: "ContentMarker-c08e", heading: "HeadingMarker-51fa" };
const passageText = `${markers.heading}\n${markers.content} explains refunds within thirty days.`;
let database: pg.Pool;
let fake: FakeProxy;
let service: RunningService;
let key: string;
let organizationID: string;
let assistantID: string;

interface Row {
  file_id: string;
  metadata: Buffer;
  content: Buffer;
  passages: Buffer;
  vectors: Buffer;
  passage_count: number;
}

async function rows(): Promise<Row[]> {
  return (await database.query<Row>("SELECT file_id, metadata, content, passages, vectors, passage_count FROM knowledge_files WHERE assistant_id = $1 ORDER BY file_id", [assistantID])).rows;
}

function stored(row: Row): StoredIndex {
  return { passages: row.passages, vectors: row.vectors, passageCount: row.passage_count };
}

function flipped(bytes: Buffer): Buffer {
  const copy = Buffer.from(bytes);
  copy.writeUInt8(copy.readUInt8(copy.length - 1) ^ 1, copy.length - 1);
  return copy;
}

async function uploadIndexed(name: string, content: string): Promise<string> {
  const fileID = randomUUID();
  await call(service.url, "PUT", `/v1/assistants/${assistantID}/knowledge-base/files/${fileID}`, { key, body: { name, mediaType: "text/markdown", content } });
  await waitFor(async () => (await database.query("SELECT 1 FROM knowledge_files WHERE file_id = $1 AND state = 'indexed'", [fileID])).rows.length === 1, 1_500);
  return fileID;
}

beforeAll(async () => {
  await fresh.create();
  database = new pg.Pool({ connectionString: fresh.url, max: 2 });
  fake = await startFakeProxy();
  service = await startTestService(serviceConfig(fake, { databaseURL: fresh.url }));
  const organization = await createTestOrganization(service.url);
  key = organization.bootstrapKey.key;
  organizationID = organization.organizationID;
  assistantID = (await createTestAssistant(service.url, key)).assistantID;
});

afterAll(async () => {
  await service.close();
  await fake.close();
  await database.end();
  await fresh.drop();
});

describe("the Knowledge Base at rest", () => {
  it("stores names, content, passages and vectors only as ciphertext, in rows and in every query", { timeout: 120_000 }, async () => {
    const queries = recordQueries();
    try {
      await uploadIndexed(`${markers.name}.md`, `# ${markers.heading}\n\n${markers.content} explains refunds within thirty days.`);
      const [vector] = await new OnnxEmbedder(defaultEmbeddingModelDirectory).embed([passageText], EmbedKind.Passage);
      const raw = Buffer.alloc(64);
      for (let index = 0; index < 16; index += 1) {
        raw.writeFloatLE(vector?.[index] ?? 0, index * 4);
      }
      const [row] = await rows();
      const opened = openFileIndex(keyring, { organizationID, assistantID, fileID: row?.file_id ?? "" }, stored(row as Row), embeddingModelID);
      expect(opened.passages).toEqual([{ headingPath: [markers.heading], text: `${markers.content} explains refunds within thirty days.` }]);
      expect(Buffer.from(opened.vectors[0]?.buffer ?? new ArrayBuffer(0)).subarray(0, 64).equals(Buffer.from(vector?.buffer ?? new ArrayBuffer(0)).subarray(0, 64))).toBe(true);
      expect(await sweep(database, [...Object.values(markers), raw])).toEqual([]);
      expect(queries.hits([...Object.values(markers), raw])).toEqual([]);
    } finally {
      queries.restore();
    }
  });

  it("refuses metadata moved to another file in the listing, and passages or vectors swapped between files", { timeout: 120_000 }, async () => {
    await uploadIndexed("second.md", "# Second\n\nAnother file.");
    const [first, second] = await rows();
    if (!first || !second) {
      throw new Error("two indexed files expected");
    }
    const at = (row: Row) => ({ organizationID, assistantID, fileID: row.file_id });
    expect(() => openFileIndex(keyring, at(first), stored(second), embeddingModelID)).toThrow(StoredDataIntegrityError);
    expect(() => openFileIndex(keyring, at(first), { ...stored(first), vectors: second.vectors }, embeddingModelID)).toThrow(StoredDataIntegrityError);
    await database.query("UPDATE knowledge_files SET metadata = $1 WHERE file_id = $2", [second.metadata, first.file_id]);
    const listed = await call(service.url, "GET", `/v1/assistants/${assistantID}/knowledge-base`, { key });
    expect(listed).toMatchObject({ status: 500, body: { error: "storedDataIntegrity" } });
    await database.query("UPDATE knowledge_files SET metadata = $1 WHERE file_id = $2", [first.metadata, first.file_id]);
    expect((await call(service.url, "GET", `/v1/assistants/${assistantID}/knowledge-base`, { key })).status).toBe(200);
  });

  it("refuses one flipped bit in a file's sealed name, content, passages or vectors", async () => {
    const [row] = await rows();
    if (!row) {
      throw new Error("an indexed file expected");
    }
    const context = { organizationID, assistantID, fileID: row.file_id };
    expect(() => openContent(keyring, context, row.content)).not.toThrow();
    expect(() => openContent(keyring, context, flipped(row.content))).toThrow(StoredDataIntegrityError);
    expect(() => openFileIndex(keyring, context, { ...stored(row), passages: flipped(row.passages) }, embeddingModelID)).toThrow(StoredDataIntegrityError);
    expect(() => openFileIndex(keyring, context, { ...stored(row), vectors: flipped(row.vectors) }, embeddingModelID)).toThrow(StoredDataIntegrityError);
    await database.query("UPDATE knowledge_files SET metadata = $1 WHERE file_id = $2", [flipped(row.metadata), row.file_id]);
    expect(await call(service.url, "GET", `/v1/assistants/${assistantID}/knowledge-base`, { key })).toMatchObject({ status: 500, body: { error: "storedDataIntegrity" } });
    await database.query("UPDATE knowledge_files SET metadata = $1 WHERE file_id = $2", [row.metadata, row.file_id]);
    expect((await call(service.url, "GET", `/v1/assistants/${assistantID}/knowledge-base`, { key })).status).toBe(200);
  });
});
