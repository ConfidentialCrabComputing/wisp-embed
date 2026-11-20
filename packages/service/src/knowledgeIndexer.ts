import type pg from "pg";
import type { PoolOptions } from "./database.js";
import { EmbedKind, maxEmbedCharacters, maxInputTokens } from "./embedder.js";
import type { Embedder } from "./embedder.js";
import { fileToIndex, markFailed, markIndexed, passageAllowance, unfinishedJobs } from "./knowledgeIndexing.js";
import type { IndexingJob, RescanCursor } from "./knowledgeIndexing.js";
import { embeddedText, splitSections } from "./knowledgeSplit.js";
import type { Passage } from "./knowledgeSplit.js";
import { reduceToSections } from "./knowledgeText.js";
import type { KnowledgeMediaType } from "./knowledgeText.js";
import type { LogSink, Outcome } from "./log.js";
import type { Keyring } from "./rootKey.js";
import { StoredDataIntegrityError } from "./sealedBox.js";

export interface KnowledgeIndexer {
  enqueue: (job: IndexingJob) => void;
  stop: () => Promise<void>;
}

export const indexerRoute = "knowledge indexer";

export const indexerPoolOptions: PoolOptions = { max: 1, statementTimeoutMs: 120_000, queryTimeoutMs: 130_000 };

const rescanMs = 60_000;

const queueCapacity = 1_000;

const embeddingBatch = 16;

const targetWords = 300;

class IndexingRefused extends Error {
  constructor(readonly outcome: Outcome = "knowledgeIndexFailed") {
    super(outcome);
  }
}

class IndexingStopped extends Error {}

async function failureAsUndefined<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof IndexingStopped) {
      throw error;
    }
    return undefined;
  }
}

function jobKey(job: IndexingJob): string {
  return `${job.organizationID}/${job.assistantID}/${job.fileID}/${job.uploadID}`;
}

/*
 * Indexes uploaded files one at a time, in the order they were queued:
 * reduce, split, refuse a file that would pass the passage ceiling, embed in
 * batches of embeddingBatch awaited one by one, then store. A file that
 * cannot be processed (no model, an inference error, the ceiling) is marked
 * failed; content that does not open under this service's keys, or a
 * database error, leaves it indexing for the next rescan. At most
 * queueCapacity files wait in the queue; one found beyond that, uploaded or
 * rescanned, stays indexing until a rescan reaches it. Rescans run at start
 * and every rescanMs, reading as many unfinished files as the queue has
 * room for, in creation order, and go on from where they stopped as soon
 * as the queue empties. stop() lets the running batch, or a commit
 * already under way, finish, starts nothing else and leaves an unfinished
 * file indexing. Logs carry outcomes only.
 */
export function startKnowledgeIndexer(pool: pg.Pool, keyring: Keyring, embedder: Embedder, log: LogSink): KnowledgeIndexer {
  const queue: IndexingJob[] = [];
  const pending = new Set<string>();
  let stopped = false;
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cursor: RescanCursor | undefined;

  const record = (outcome: Outcome, started: number) => {
    let status = 500;
    if (outcome === "knowledgeIndexFailed") {
      status = 422;
    }
    log({ route: indexerRoute, status, durationMs: Math.round(performance.now() - started), outcome });
  };

  const passagesOf = async (mediaType: KnowledgeMediaType, content: string, allowance: number): Promise<Passage[]> => {
    const measure = await embedder.inputTokens(EmbedKind.Passage);
    return splitSections(reduceToSections(mediaType, content), { measure, maxTokens: maxInputTokens, maxCharacters: maxEmbedCharacters, targetWords }, allowance);
  };

  const embedAll = async (passages: Passage[]): Promise<Float32Array[]> => {
    const vectors: Float32Array[] = [];
    for (let start = 0; start < passages.length; start += embeddingBatch) {
      if (stopped) {
        throw new IndexingStopped();
      }
      const batch = passages.slice(start, start + embeddingBatch).map(embeddedText);
      vectors.push(...(await embedder.embed(batch, EmbedKind.Passage)));
    }
    return vectors;
  };

  const refuse = async (job: IndexingJob): Promise<never> => {
    await markFailed(pool, job);
    throw new IndexingRefused();
  };

  const contentOf = async (job: IndexingJob) => {
    try {
      return await fileToIndex(pool, keyring, job);
    } catch (error) {
      if (error instanceof StoredDataIntegrityError) {
        throw new IndexingRefused("storedDataIntegrity");
      }
      throw error;
    }
  };

  const index = async (job: IndexingJob): Promise<void> => {
    const file = await contentOf(job);
    if (!file) {
      return;
    }
    const allowance = await passageAllowance(pool, job);
    const passages = await failureAsUndefined(() => passagesOf(file.mediaType, file.content, allowance));
    if (passages === undefined || passages.length > allowance) {
      return refuse(job);
    }
    const vectors = await failureAsUndefined(() => embedAll(passages));
    if (vectors === undefined) {
      return refuse(job);
    }
    if (stopped) {
      throw new IndexingStopped();
    }
    if ((await markIndexed(pool, keyring, job, embedder.model, passages, vectors)) === "failed") {
      throw new IndexingRefused();
    }
  };

  const drain = async () => {
    while (!stopped && queue.length > 0) {
      const job = queue.shift() as IndexingJob;
      const started = performance.now();
      try {
        await index(job);
      } catch (error) {
        if (error instanceof IndexingRefused) {
          record(error.outcome, started);
        } else if (!(error instanceof IndexingStopped)) {
          record("internalError", started);
        }
      } finally {
        pending.delete(jobKey(job));
      }
    }
  };

  const startDraining = () => {
    if (running || stopped) {
      return;
    }
    running = drain().finally(() => {
      running = undefined;
      if (queue.length > 0) {
        startDraining();
      } else if (cursor) {
        scheduleRescan(0);
      }
    });
  };

  const enqueue = (job: IndexingJob) => {
    if (stopped || pending.has(jobKey(job)) || queue.length >= queueCapacity) {
      return;
    }
    pending.add(jobKey(job));
    queue.push(job);
    startDraining();
  };

  const scheduleRescan = (delayMs: number) => {
    clearTimeout(timer);
    if (!stopped) {
      timer = setTimeout(() => void rescan(), delayMs);
      timer.unref();
    }
  };

  const rescan = async () => {
    scheduleRescan(rescanMs);
    const room = queueCapacity - queue.length;
    if (room <= 0) {
      return;
    }
    try {
      const batch = await unfinishedJobs(pool, room, cursor);
      cursor = batch.last;
      for (const job of batch.jobs) {
        enqueue(job);
      }
    } catch {
      record("internalError", performance.now());
    }
  };
  void rescan();

  return {
    enqueue,
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
