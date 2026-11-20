import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Queryable } from "../src/database.js";
import { embeddingDimensions } from "../src/embedder.js";
import { createKnowledgeCache } from "../src/knowledgeCache.js";
import { sealIndex, sealMetadata } from "../src/knowledgeStore.js";
import { createKeyring } from "../src/rootKey.js";
import { StoredDataIntegrityError } from "../src/sealedBox.js";

const keyring = createKeyring(randomBytes(32));
const model = "multilingual-e5-small";
const organizationID = randomUUID();
const assistantID = randomUUID();

interface Row {
  revision: string;
  file_id: string | null;
  metadata: Buffer | null;
  passages: Buffer | null;
  vectors: Buffer | null;
  passage_count: number | null;
}

function vector(value: number): Float32Array {
  return Float32Array.from({ length: embeddingDimensions }, (_, index) => value + index / 1_000);
}

function fileRow(revision: number, name: string, texts: string[], first = 0.1, assistant = assistantID): Row {
  const context = { organizationID, assistantID: assistant, fileID: randomUUID() };
  const index = { passages: texts.map((text) => ({ headingPath: [name, "Section"], text })), vectors: texts.map((_, position) => vector(first + position)) };
  const sealed = sealIndex(keyring, context, model, index);
  return { revision: String(revision), file_id: context.fileID, metadata: sealMetadata(keyring, context, { name, mediaType: "text/markdown" }), ...sealed, passage_count: texts.length };
}

interface Deferred {
  release: () => void;
}

function database(answers: (() => Row[])[]): { db: Queryable; calls: () => number; hold: () => Deferred } {
  let calls = 0;
  let gate: Promise<void> | undefined;
  const db = {
    query: async () => {
      const answer = answers[Math.min(calls, answers.length - 1)] ?? (() => []);
      calls += 1;
      const waiting = gate;
      gate = undefined;
      await waiting;
      return { rows: answer() };
    },
  } as unknown as Queryable;
  return {
    db,
    calls: () => calls,
    hold: () => {
      let release: () => void = () => undefined;
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { release };
    },
  };
}

describe("the Knowledge Base cache", () => {
  it("opens every indexed file into passages labelled with their file, one contiguous vector array, and the revision read with them", async () => {
    const rows = [fileRow(4, "billing.md", ["Cancel from Settings.", "Refunds within 30 days."], 0.1), fileRow(4, "keys.md", ["Create a key."], 0.5)];
    const { db } = database([() => rows]);
    const snapshot = await createKnowledgeCache(db, keyring, model, 1 << 30).read(organizationID, assistantID, 4);
    expect(snapshot.revision).toBe(4);
    expect(snapshot.passages).toEqual([
      { fileName: "billing.md", headingPath: ["billing.md", "Section"], text: "Cancel from Settings." },
      { fileName: "billing.md", headingPath: ["billing.md", "Section"], text: "Refunds within 30 days." },
      { fileName: "keys.md", headingPath: ["keys.md", "Section"], text: "Create a key." },
    ]);
    expect(snapshot.vectors).toHaveLength(3 * embeddingDimensions);
    expect(snapshot.vectors[2 * embeddingDimensions]).toBeCloseTo(0.5);
    const empty = await createKnowledgeCache(database([() => [{ revision: "2", file_id: null, metadata: null, passages: null, vectors: null, passage_count: null }]]).db, keyring, model, 1 << 30).read(organizationID, assistantID, 2);
    expect(empty).toEqual({ revision: 2, passages: [], vectors: new Float32Array(0) });
  });

  it("serves the cached snapshot for the same or an older revision, and loads again for a newer one", async () => {
    const { db, calls } = database([() => [fileRow(2, "a.md", ["one"])], () => [fileRow(3, "a.md", ["one", "two"])]]);
    const cache = createKnowledgeCache(db, keyring, model, 1 << 30);
    expect((await cache.read(organizationID, assistantID, 2)).passages).toHaveLength(1);
    expect((await cache.read(organizationID, assistantID, 1)).passages).toHaveLength(1);
    expect(calls()).toBe(1);
    expect((await cache.read(organizationID, assistantID, 3)).passages).toHaveLength(2);
    expect(calls()).toBe(2);
  });

  it("shares a running load only with Turns that observed the same revision, and never lets a slow older load replace a newer snapshot", async () => {
    const { db, calls, hold } = database([() => [fileRow(5, "old.md", ["old"])], () => [fileRow(6, "new.md", ["new"])]]);
    const cache = createKnowledgeCache(db, keyring, model, 1 << 30);
    const slow = hold();
    const first = cache.read(organizationID, assistantID, 5);
    const joined = cache.read(organizationID, assistantID, 5);
    const newer = await cache.read(organizationID, assistantID, 6);
    expect(calls()).toBe(2);
    expect(newer.revision).toBe(6);
    slow.release();
    expect((await first).revision).toBe(5);
    expect(await joined).toBe(await first);
    expect((await cache.read(organizationID, assistantID, 5)).revision).toBe(6);
    expect(calls()).toBe(2);
  });

  it("evicts the least recently used Knowledge Base past its byte limit, and serves without keeping one larger than the limit", async () => {
    const other = randomUUID();
    const { db, calls } = database([() => [fileRow(1, "a.md", ["a"])], () => [fileRow(1, "b.md", ["b"], 0.1, other)], () => [fileRow(1, "a.md", ["a"])]]);
    const cache = createKnowledgeCache(db, keyring, model, 3_000);
    await cache.read(organizationID, assistantID, 1);
    await cache.read(organizationID, other, 1);
    expect(calls()).toBe(2);
    await cache.read(organizationID, other, 1);
    expect(calls()).toBe(2);
    await cache.read(organizationID, assistantID, 1);
    expect(calls()).toBe(3);
    const tiny = database([() => [fileRow(1, "a.md", ["a"])]]);
    const small = createKnowledgeCache(tiny.db, keyring, model, 100);
    expect((await small.read(organizationID, assistantID, 1)).passages).toHaveLength(1);
    await small.read(organizationID, assistantID, 1);
    expect(tiny.calls()).toBe(2);
  });

  it("counts an empty Knowledge Base in the byte limit, so many of them are evicted too", async () => {
    const empty = (): Row[] => [{ revision: "1", file_id: null, metadata: null, passages: null, vectors: null, passage_count: null }];
    const { db, calls } = database([empty]);
    const cache = createKnowledgeCache(db, keyring, model, 1_500);
    const assistants = [randomUUID(), randomUUID(), randomUUID()];
    for (const assistant of assistants) {
      await cache.read(organizationID, assistant, 1);
    }
    await cache.read(organizationID, assistants[2] ?? "", 1);
    expect(calls()).toBe(3);
    await cache.read(organizationID, assistants[0] ?? "", 1);
    expect(calls()).toBe(4);
  });

  it("rejects a load that reads an older revision than the Turn observed", async () => {
    const { db } = database([() => [{ revision: "0", file_id: null, metadata: null, passages: null, vectors: null, passage_count: null }]]);
    await expect(createKnowledgeCache(db, keyring, model, 1 << 30).read(organizationID, assistantID, 3)).rejects.toThrow("older than the revision");
  });

  it("rejects a load whose sealed data does not open, keeps nothing, and loads again on the next read", async () => {
    const good = fileRow(3, "a.md", ["a"]);
    const moved = { ...fileRow(3, "b.md", ["b"]), metadata: good.metadata };
    const { db, calls } = database([() => [good, moved], () => [good]]);
    const cache = createKnowledgeCache(db, keyring, model, 1 << 30);
    await expect(cache.read(organizationID, assistantID, 3)).rejects.toThrow(StoredDataIntegrityError);
    expect((await cache.read(organizationID, assistantID, 3)).passages).toHaveLength(1);
    expect(calls()).toBe(2);
  });
});
