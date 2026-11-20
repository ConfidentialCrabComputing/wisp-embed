import type pg from "pg";
import { inTransaction } from "./database.js";
import type { Queryable } from "./database.js";
import { raiseRevision } from "./knowledgeFiles.js";
import type { Passage } from "./knowledgeSplit.js";
import { openContent, openMetadata, sealIndex } from "./knowledgeStore.js";
import type { KnowledgeFileContext } from "./knowledgeStore.js";
import type { KnowledgeMediaType } from "./knowledgeText.js";
import type { Keyring } from "./rootKey.js";

export interface IndexingJob extends KnowledgeFileContext {
  uploadID: string;
}

export const maxPassagesPerAssistant = 50_000;

const byUpload = "organization_id = $1 AND assistant_id = $2 AND file_id = $3 AND upload_id = $4";

function uploadParameters(job: IndexingJob): string[] {
  return [job.organizationID, job.assistantID, job.fileID, job.uploadID];
}

export interface RescanCursor extends KnowledgeFileContext {
  createdAt: string;
}

export async function unfinishedJobs(db: Queryable, limit: number, after?: RescanCursor): Promise<{ jobs: IndexingJob[]; last?: RescanCursor }> {
  const { rows } = await db.query<{ organization_id: string; assistant_id: string; file_id: string; upload_id: string; created_at: string }>(
    `SELECT organization_id, assistant_id, file_id, upload_id, created_at::text AS created_at FROM knowledge_files
      WHERE state = 'indexing' AND ($2::timestamptz IS NULL OR (created_at, organization_id, assistant_id, file_id) > ($2, $3::uuid, $4::uuid, $5::uuid))
      ORDER BY created_at, organization_id, assistant_id, file_id LIMIT $1`,
    [limit, after?.createdAt ?? null, after?.organizationID ?? null, after?.assistantID ?? null, after?.fileID ?? null],
  );
  const jobs = rows.map((row) => ({ organizationID: row.organization_id, assistantID: row.assistant_id, fileID: row.file_id, uploadID: row.upload_id }));
  const final = rows.at(-1);
  if (!final || rows.length < limit) {
    return { jobs };
  }
  return { jobs, last: { createdAt: final.created_at, organizationID: final.organization_id, assistantID: final.assistant_id, fileID: final.file_id } };
}

export async function fileToIndex(db: Queryable, keyring: Keyring, job: IndexingJob): Promise<{ mediaType: KnowledgeMediaType; content: string } | undefined> {
  const { rows } = await db.query<{ metadata: Buffer; content: Buffer }>(`SELECT metadata, content FROM knowledge_files WHERE ${byUpload} AND state = 'indexing'`, uploadParameters(job));
  const row = rows[0];
  if (!row) {
    return undefined;
  }
  return { mediaType: openMetadata(keyring, job, row.metadata).mediaType, content: openContent(keyring, job, row.content) };
}

async function indexedPassages(db: Queryable, job: IndexingJob): Promise<number> {
  const { rows } = await db.query<{ total: string }>(
    "SELECT coalesce(sum(passage_count), 0)::bigint AS total FROM knowledge_files WHERE organization_id = $1 AND assistant_id = $2 AND state = 'indexed' AND file_id <> $3",
    [job.organizationID, job.assistantID, job.fileID],
  );
  return Number(rows[0]?.total ?? 0);
}

export async function passageAllowance(db: Queryable, job: IndexingJob): Promise<number> {
  return maxPassagesPerAssistant - (await indexedPassages(db, job));
}

async function lockIndexing(client: Queryable, job: IndexingJob): Promise<boolean> {
  const assistant = await client.query("SELECT 1 FROM assistants WHERE organization_id = $1 AND assistant_id = $2 FOR UPDATE", [job.organizationID, job.assistantID]);
  if (assistant.rows.length === 0) {
    return false;
  }
  const file = await client.query(`SELECT 1 FROM knowledge_files WHERE ${byUpload} AND state = 'indexing' FOR UPDATE`, uploadParameters(job));
  return file.rows.length === 1;
}

async function setFailed(client: Queryable, job: IndexingJob): Promise<void> {
  await client.query(`UPDATE knowledge_files SET state = 'failed', updated_at = now() WHERE ${byUpload}`, uploadParameters(job));
}

export async function markFailed(pool: pg.Pool, job: IndexingJob): Promise<void> {
  await inTransaction(pool, async (client) => {
    if (await lockIndexing(client, job)) {
      await setFailed(client, job);
    }
  });
}

/*
 * Stores a file's passages and vectors, marks it indexed and raises its
 * Assistant's Knowledge Base revision, all at once and only while this very
 * upload is still indexing, the Assistant locked before the file. A file
 * deleted in the meantime, or deleted and uploaded again, is left alone; one
 * that would take the Assistant past maxPassagesPerAssistant is marked failed.
 */
export async function markIndexed(pool: pg.Pool, keyring: Keyring, job: IndexingJob, model: string, passages: Passage[], vectors: Float32Array[]): Promise<"indexed" | "failed" | "gone"> {
  return inTransaction(pool, async (client) => {
    if (!(await lockIndexing(client, job))) {
      return "gone";
    }
    if (passages.length > (await passageAllowance(client, job))) {
      await setFailed(client, job);
      return "failed";
    }
    const sealed = sealIndex(keyring, job, model, { passages, vectors });
    await client.query(`UPDATE knowledge_files SET state = 'indexed', passages = $5, vectors = $6, passage_count = $7, updated_at = now() WHERE ${byUpload}`, [
      ...uploadParameters(job),
      sealed.passages,
      sealed.vectors,
      passages.length,
    ]);
    await raiseRevision(client, job.assistantID);
    return "indexed";
  });
}
