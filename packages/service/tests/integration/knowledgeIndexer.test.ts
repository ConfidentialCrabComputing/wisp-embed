import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPool, requestPoolOptions } from "../../src/database.js";
import { embeddingDimensions } from "../../src/embedder.js";
import type { Embedder } from "../../src/embedder.js";
import { deleteFile, uploadFile } from "../../src/knowledgeFiles.js";
import { indexerPoolOptions, startKnowledgeIndexer } from "../../src/knowledgeIndexer.js";
import { unfinishedJobs } from "../../src/knowledgeIndexing.js";
import { embeddingProcessor } from "../../src/knowledgeProcessing.js";
import type { IndexingJob, RescanCursor } from "../../src/knowledgeIndexing.js";
import { openFileIndex, sealContent, sealMetadata } from "../../src/knowledgeStore.js";
import { embeddingModelID } from "../../src/onnxEmbedder.js";
import { createKeyring } from "../../src/rootKey.js";
import { createTestAssistant, createTestOrganization } from "../helpers/api.js";
import { startFakeProxy } from "../helpers/fakeProxy.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { rootKey, serviceConfig, startTestService, waitFor } from "../helpers/stack.js";

const fresh = isolatedDatabase("wisp_embed_knowledge_indexer");
const keyring = createKeyring(rootKey);
let database: pg.Pool;
let requests: pg.Pool;
let organizationID: string;
let assistantID: string;

interface LatchedEmbedder extends Embedder {
  batches: string[][];
  release: () => void;
}

function latchedEmbedder(): LatchedEmbedder {
  let release: () => void = () => undefined;
  const latch = new Promise<void>((resolve) => {
    release = resolve;
  });
  const batches: string[][] = [];
  return {
    model: embeddingModelID,
    batches,
    release: () => release(),
    embed: async (texts) => {
      batches.push(texts);
      await latch;
      return texts.map((text) => Float32Array.from({ length: embeddingDimensions }, (_, index) => (text.length + index) / 1_000));
    },
    inputTokens: async () => (text: string) => 2 + Math.ceil(text.length / 4),
  };
}

async function fileRow(fileID: string): Promise<{ state: string; passages: Buffer | null; vectors: Buffer | null; passage_count: number } | undefined> {
  return (await database.query("SELECT state, passages, vectors, passage_count FROM knowledge_files WHERE file_id = $1", [fileID])).rows[0];
}

async function revision(): Promise<number> {
  return Number((await database.query<{ revision: string }>("SELECT knowledge_revision AS revision FROM assistants WHERE assistant_id = $1", [assistantID])).rows[0]?.revision);
}

beforeAll(async () => {
  await fresh.create();
  const fake = await startFakeProxy();
  const service = await startTestService(serviceConfig(fake, { databaseURL: fresh.url }));
  const organization = await createTestOrganization(service.url);
  organizationID = organization.organizationID;
  assistantID = (await createTestAssistant(service.url, organization.bootstrapKey.key)).assistantID;
  await service.close();
  await fake.close();
  database = new pg.Pool({ connectionString: fresh.url, max: 2 });
  requests = createPool(fresh.url, requestPoolOptions);
});

afterAll(async () => {
  await requests.end();
  await database.end();
  await fresh.drop();
});

describe("the Knowledge Base indexer", () => {
  it("stores nothing from a job whose file was deleted and uploaded again under the same id, and indexes the new upload", async () => {
    const pool = createPool(fresh.url, indexerPoolOptions);
    const embedder = latchedEmbedder();
    const scope = { organizationID, assistantIDs: null };
    const fileID = randomUUID();
    const old = await uploadFile(requests, keyring, scope, assistantID, fileID, { name: "old.md", mediaType: "text/markdown", content: "# Old\n\nOld content." });
    expect(old.kind).toBe("created");
    const indexer = startKnowledgeIndexer(pool, keyring, embeddingProcessor(embedder), () => undefined);
    try {
      await waitFor(() => embedder.batches.length === 1);
      expect(await deleteFile(requests, scope, assistantID, fileID)).toBe("deleted");
      const replacement = await uploadFile(requests, keyring, scope, assistantID, fileID, { name: "new.md", mediaType: "text/markdown", content: "# New\n\nNew content." });
      if (replacement.kind !== "created") {
        throw new Error("the replacement must be stored");
      }
      indexer.enqueue({ organizationID, assistantID, fileID, uploadID: replacement.uploadID });
      embedder.release();
      await waitFor(async () => (await fileRow(fileID))?.state === "indexed", 1_500);
      const row = await fileRow(fileID);
      const index = openFileIndex(keyring, { organizationID, assistantID, fileID }, { passages: row?.passages as Buffer, vectors: row?.vectors as Buffer, passageCount: row?.passage_count ?? 0 }, embeddingModelID);
      expect(index.passages).toEqual([{ headingPath: ["New"], text: "New content." }]);
      expect(await revision()).toBe(2);
    } finally {
      await indexer.stop();
      await pool.end();
    }
  });

  it("picks up a file left indexing at the next rescan, a minute later", async () => {
    const pool = createPool(fresh.url, indexerPoolOptions);
    const embedder = latchedEmbedder();
    embedder.release();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const indexer = startKnowledgeIndexer(pool, keyring, embeddingProcessor(embedder), () => undefined);
    try {
      await vi.advanceTimersByTimeAsync(1_000);
      const fileID = randomUUID();
      await uploadFile(requests, keyring, { organizationID, assistantIDs: null }, assistantID, fileID, { name: "later.md", mediaType: "text/markdown", content: "# Later\n\nFound by the rescan." });
      await vi.advanceTimersByTimeAsync(30_000);
      expect((await fileRow(fileID))?.state).toBe("indexing");
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.waitFor(async () => expect((await fileRow(fileID))?.state).toBe("indexed"), { timeout: 10_000, interval: 50 });
    } finally {
      vi.useRealTimers();
      await indexer.stop();
      await pool.end();
    }
  });

  it("works through more unfinished files than one rescan batch after a single start", { timeout: 120_000 }, async () => {
    const pool = createPool(fresh.url, indexerPoolOptions);
    const embedder = latchedEmbedder();
    embedder.release();
    const files = Array.from({ length: 1_005 }, () => ({ organizationID, assistantID, fileID: randomUUID() }));
    await database.query(
      `INSERT INTO knowledge_files (organization_id, assistant_id, file_id, upload_id, metadata, content, byte_size, state)
        SELECT $1, $2, file_id, gen_random_uuid(), metadata, content, 4, 'indexing' FROM unnest($3::uuid[], $4::bytea[], $5::bytea[]) AS f(file_id, metadata, content)`,
      [
        organizationID,
        assistantID,
        files.map((file) => file.fileID),
        files.map((file) => sealMetadata(keyring, file, { name: "bulk.txt", mediaType: "text/plain" })),
        files.map((file) => sealContent(keyring, file, "Bulk")),
      ],
    );
    const indexer = startKnowledgeIndexer(pool, keyring, embeddingProcessor(embedder), () => undefined);
    try {
      await waitFor(async () => {
        const { rows } = await database.query<{ left: string }>("SELECT count(*) AS left FROM knowledge_files WHERE state = 'indexing'");
        return rows[0]?.left === "0";
      }, 10_000);
      const { rows } = await database.query<{ indexed: string }>("SELECT count(*) AS indexed FROM knowledge_files WHERE file_id = ANY($1::uuid[]) AND state = 'indexed'", [files.map((file) => file.fileID)]);
      expect(rows[0]?.indexed).toBe("1005");
    } finally {
      await indexer.stop();
      await pool.end();
      await database.query("DELETE FROM knowledge_files WHERE file_id = ANY($1::uuid[])", [files.map((file) => file.fileID)]);
    }
  });

  it("queues at most 1,000 files and leaves one found beyond that indexing until the next rescan", { timeout: 120_000 }, async () => {
    const pool = createPool(fresh.url, indexerPoolOptions);
    const embedder = latchedEmbedder();
    const stored = async (name: string): Promise<IndexingJob> => {
      const fileID = randomUUID();
      const outcome = await uploadFile(requests, keyring, { organizationID, assistantIDs: null }, assistantID, fileID, { name: `${name}.txt`, mediaType: "text/plain", content: name });
      if (outcome.kind !== "created") {
        throw new Error("the file must be stored");
      }
      return { organizationID, assistantID, fileID, uploadID: outcome.uploadID };
    };
    const first = await stored("first");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const indexer = startKnowledgeIndexer(pool, keyring, embeddingProcessor(embedder), () => undefined);
    try {
      await vi.waitFor(() => expect(embedder.batches).toHaveLength(1), { timeout: 10_000, interval: 20 });
      for (let index = 0; index < 1_000; index += 1) {
        indexer.enqueue({ organizationID, assistantID, fileID: randomUUID(), uploadID: randomUUID() });
      }
      const late = await stored("late");
      indexer.enqueue(late);
      embedder.release();
      await vi.waitFor(async () => expect((await fileRow(first.fileID))?.state).toBe("indexed"), { timeout: 10_000, interval: 20 });
      const sentinel = await stored("sentinel");
      indexer.enqueue(sentinel);
      await vi.waitFor(async () => expect((await fileRow(sentinel.fileID))?.state).toBe("indexed"), { timeout: 30_000, interval: 50 });
      expect((await fileRow(late.fileID))?.state).toBe("indexing");
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(async () => expect((await fileRow(late.fileID))?.state).toBe("indexed"), { timeout: 10_000, interval: 50 });
    } finally {
      vi.useRealTimers();
      await indexer.stop();
      await pool.end();
    }
  });

  it("pages unfinished files without skipping two that share a creation time and a file id", async () => {
    const fileID = randomUUID();
    const otherOrganizationID = randomUUID();
    await database.query(
      `INSERT INTO knowledge_files (organization_id, assistant_id, file_id, upload_id, metadata, content, byte_size, state)
        VALUES ($1, $3, $4, gen_random_uuid(), '\\x00', '\\x00', 0, 'indexing'), ($2, $3, $4, gen_random_uuid(), '\\x00', '\\x00', 0, 'indexing')`,
      [organizationID, otherOrganizationID, assistantID, fileID],
    );
    const seen: IndexingJob[] = [];
    let cursor: RescanCursor | undefined;
    do {
      const page = await unfinishedJobs(database, 1, cursor);
      seen.push(...page.jobs);
      cursor = page.last;
    } while (cursor && seen.length < 100);
    expect(seen.filter((job) => job.fileID === fileID).map((job) => job.organizationID).sort()).toEqual([organizationID, otherOrganizationID].sort());
    await database.query("DELETE FROM knowledge_files WHERE file_id = $1", [fileID]);
  });

  it("marks a file failed when inference throws, and goes on with the next file", async () => {
    const pool = createPool(fresh.url, indexerPoolOptions);
    const embedder = latchedEmbedder();
    embedder.release();
    let failures = 1;
    const failingOnce: Embedder = {
      ...embedder,
      embed: async (texts, kind) => {
        if (failures > 0) {
          failures -= 1;
          throw new Error("inference failed");
        }
        return embedder.embed(texts, kind);
      },
    };
    const scope = { organizationID, assistantIDs: null };
    const failed = randomUUID();
    const next = randomUUID();
    await uploadFile(requests, keyring, scope, assistantID, failed, { name: "failed.md", mediaType: "text/markdown", content: "# Failed\n\nInference throws." });
    await uploadFile(requests, keyring, scope, assistantID, next, { name: "next.md", mediaType: "text/markdown", content: "# Next\n\nIndexed." });
    const indexer = startKnowledgeIndexer(pool, keyring, embeddingProcessor(failingOnce), () => undefined);
    try {
      await waitFor(async () => (await fileRow(next))?.state === "indexed", 1_500);
      expect((await fileRow(failed))?.state).toBe("failed");
    } finally {
      await indexer.stop();
      await pool.end();
      await deleteFile(requests, scope, assistantID, failed);
      await deleteFile(requests, scope, assistantID, next);
    }
  });

  it("commits nothing when stopped during the only batch", async () => {
    const pool = createPool(fresh.url, indexerPoolOptions);
    const embedder = latchedEmbedder();
    const fileID = randomUUID();
    await uploadFile(requests, keyring, { organizationID, assistantIDs: null }, assistantID, fileID, { name: "one.md", mediaType: "text/markdown", content: "# One\n\nSingle batch." });
    const before = await revision();
    const indexer = startKnowledgeIndexer(pool, keyring, embeddingProcessor(embedder), () => undefined);
    await waitFor(() => embedder.batches.length === 1);
    const stopping = indexer.stop();
    embedder.release();
    await stopping;
    await pool.end();
    expect(await fileRow(fileID)).toMatchObject({ state: "indexing", passages: null });
    expect(await revision()).toBe(before);
    await deleteFile(requests, { organizationID, assistantIDs: null }, assistantID, fileID);
  });

  it("finishes the running batch on stop, starts no other and leaves the file indexing", async () => {
    const pool = createPool(fresh.url, indexerPoolOptions);
    const embedder = latchedEmbedder();
    const fileID = randomUUID();
    const content = Array.from({ length: 40 }, (_, index) => `## Part ${index}\n\nText ${index}.`).join("\n\n");
    await uploadFile(requests, keyring, { organizationID, assistantIDs: null }, assistantID, fileID, { name: "parts.md", mediaType: "text/markdown", content });
    const before = await revision();
    const indexer = startKnowledgeIndexer(pool, keyring, embeddingProcessor(embedder), () => undefined);
    await waitFor(() => embedder.batches.length === 1);
    const stopping = indexer.stop();
    let stopped = false;
    void stopping.then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stopped).toBe(false);
    embedder.release();
    await stopping;
    await pool.end();
    expect(embedder.batches.map((batch) => batch.length)).toEqual([16]);
    expect(await fileRow(fileID)).toMatchObject({ state: "indexing", passages: null, passage_count: 0 });
    expect(await revision()).toBe(before);
    await deleteFile(requests, { organizationID, assistantIDs: null }, assistantID, fileID);
  });
});
