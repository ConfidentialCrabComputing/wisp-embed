import type { PoolOptions, Queryable } from "./database.js";
import { embeddingDimensions } from "./embedder.js";
import { openFileIndex, openMetadata } from "./knowledgeStore.js";
import type { Keyring } from "./rootKey.js";

export interface KnowledgePassage {
  fileName: string;
  headingPath: string[];
  text: string;
}

export interface KnowledgeSnapshot {
  revision: number;
  passages: KnowledgePassage[];
  vectors: Float32Array;
}

export interface KnowledgeCache {
  read: (organizationID: string, assistantID: string, observedRevision: number) => Promise<KnowledgeSnapshot>;
}

interface KnowledgeRow {
  revision: string;
  file_id: string | null;
  metadata: Buffer | null;
  passages: Buffer | null;
  vectors: Buffer | null;
  passage_count: number | null;
}

export const knowledgeLoadPoolOptions: PoolOptions = { max: 2, statementTimeoutMs: 60_000, queryTimeoutMs: 65_000 };

const passageOverheadBytes = 128;
const entryOverheadBytes = 512;

function sizeOf(snapshot: KnowledgeSnapshot): number {
  const text = snapshot.passages.reduce((total, passage) => total + passage.fileName.length + passage.text.length + passage.headingPath.join("").length, 0);
  return entryOverheadBytes + snapshot.vectors.byteLength + 2 * text + passageOverheadBytes * snapshot.passages.length;
}

/*
 * Reads an Assistant's revision and its indexed files in one statement, so
 * the snapshot is labelled with the revision its rows belong to, and opens
 * every file's name, passages and vectors; vectors end up in one contiguous
 * array, embeddingDimensions per passage, in passage order.
 */
async function loadSnapshot(db: Queryable, keyring: Keyring, model: string, organizationID: string, assistantID: string): Promise<KnowledgeSnapshot> {
  const { rows } = await db.query<KnowledgeRow>(
    `SELECT a.knowledge_revision AS revision, f.file_id, f.metadata, f.passages, f.vectors, f.passage_count FROM assistants a
      LEFT JOIN knowledge_files f ON f.organization_id = a.organization_id AND f.assistant_id = a.assistant_id AND f.state = 'indexed'
      WHERE a.organization_id = $1 AND a.assistant_id = $2 ORDER BY f.created_at, f.file_id`,
    [organizationID, assistantID],
  );
  const passages: KnowledgePassage[] = [];
  const parts: Float32Array[] = [];
  for (const row of rows) {
    if (row.file_id === null || !row.metadata || !row.passages || !row.vectors) {
      continue;
    }
    const context = { organizationID, assistantID, fileID: row.file_id };
    const { name } = openMetadata(keyring, context, row.metadata);
    const index = openFileIndex(keyring, context, { passages: row.passages, vectors: row.vectors, passageCount: row.passage_count ?? 0 }, model);
    passages.push(...index.passages.map((passage) => ({ fileName: name, headingPath: passage.headingPath, text: passage.text })));
    parts.push(...index.vectors);
  }
  const vectors = new Float32Array(parts.length * embeddingDimensions);
  for (const [position, vector] of parts.entries()) {
    vectors.set(vector, position * embeddingDimensions);
  }
  return { revision: Number(rows[0]?.revision ?? 0), passages, vectors };
}

/*
 * Holds decrypted Knowledge Bases, least recently used first out once their
 * estimated bytes pass maxBytes; one larger than maxBytes is served and not
 * kept. A read is served from the cache when it holds the observed revision
 * or a newer one; otherwise it joins a load already running for the same
 * observed revision or starts one. A load that reads an older revision than
 * observed (the Assistant deleted meanwhile) fails. A finished load replaces
 * the cached snapshot only when it is newer, so a slow load never brings an
 * older revision back. A failed load is not kept.
 */
export function createKnowledgeCache(db: Queryable, keyring: Keyring, model: string, maxBytes: number): KnowledgeCache {
  const entries = new Map<string, { snapshot: KnowledgeSnapshot; bytes: number }>();
  const loading = new Map<string, Promise<KnowledgeSnapshot>>();
  let total = 0;
  const keep = (key: string, snapshot: KnowledgeSnapshot) => {
    const current = entries.get(key);
    if (current && current.snapshot.revision >= snapshot.revision) {
      return;
    }
    if (current) {
      entries.delete(key);
      total -= current.bytes;
    }
    const bytes = sizeOf(snapshot);
    if (bytes > maxBytes) {
      return;
    }
    entries.set(key, { snapshot, bytes });
    total += bytes;
    for (const [oldest, entry] of entries) {
      if (total <= maxBytes) {
        break;
      }
      entries.delete(oldest);
      total -= entry.bytes;
    }
  };
  return {
    read: (organizationID, assistantID, observedRevision) => {
      const key = `${organizationID}/${assistantID}`;
      const cached = entries.get(key);
      if (cached && cached.snapshot.revision >= observedRevision) {
        entries.delete(key);
        entries.set(key, cached);
        return Promise.resolve(cached.snapshot);
      }
      const loadKey = `${key}/${observedRevision}`;
      const running = loading.get(loadKey);
      if (running) {
        return running;
      }
      const load = loadSnapshot(db, keyring, model, organizationID, assistantID)
        .then((snapshot) => {
          if (snapshot.revision < observedRevision) {
            throw new Error("the Knowledge Base read is older than the revision the Turn observed");
          }
          keep(key, snapshot);
          return snapshot;
        })
        .finally(() => loading.delete(loadKey));
      loading.set(loadKey, load);
      return load;
    },
  };
}
