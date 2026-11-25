import { estimatedTokens } from "./contextWindow.js";
import type { StoredEntry } from "./conversations.js";
import { EmbedKind, embeddingDimensions, maxEmbedCharacters, maxInputTokens } from "./embedder.js";
import type { Embedder } from "./embedder.js";
import type { KnowledgeCache, KnowledgePassage, KnowledgeSnapshot } from "./knowledgeCache.js";
import { maxNameCharacters } from "./knowledgeFiles.js";
import { fittingPrefix } from "./knowledgeSplit.js";
import { dot, relativeCutoff } from "./relativeCutoff.js";

export interface KnowledgeRetriever {
  retrieve: (organizationID: string, assistantID: string, revision: number, entries: StoredEntry[], deadline: number) => Promise<KnowledgePassage[]>;
}

export const maxRetrievedPassages = 10;

export const maxConcurrentQueries = 4;

const cutoffDelta = 0.05;
const queryJoiner = "\n";
const passageFramingBytes = 64;
const referenceFramingBytes = 256;
const maxTimerMs = 2_147_483_647;

export const referenceReserveTokens = estimatedTokens(maxRetrievedPassages * (3 * maxEmbedCharacters + 6 * maxNameCharacters + passageFramingBytes) + referenceFramingBytes);

export function latestMessages(entries: StoredEntry[]): string[] {
  const texts: string[] = [];
  for (let index = entries.length - 1; index >= 0 && texts.length < 2; index -= 1) {
    const content = entries[index]?.content;
    if (content?.kind === "endUserMessage") {
      texts.push(content.text);
    }
  }
  return texts;
}

/*
 * The query embedded for a Turn: the latest End User message, then the one
 * before it, joined by a newline. Each gets half of the model's input once
 * the "query: " framing and the newline are counted, in tokens and in
 * characters, so a long message never pushes the other out; the joined
 * query is measured again and its longer half shortened until it fits.
 */
export function retrievalQuery(messages: string[], measure: (text: string) => number): string {
  const base = measure("");
  const own = (text: string) => measure(text) - base;
  const halfTokens = Math.floor((maxInputTokens - base - own(queryJoiner)) / 2);
  const halfCharacters = Math.floor((maxEmbedCharacters - queryJoiner.length) / 2);
  const halves = messages.map((message) => fittingPrefix(message.trim(), halfCharacters, halfTokens, own));
  let query = halves.join(queryJoiner);
  while (measure(query) > maxInputTokens && query.length > 0) {
    let longest = 0;
    for (const [index, half] of halves.entries()) {
      if (half.length > (halves[longest] ?? "").length) {
        longest = index;
      }
    }
    const half = halves[longest] ?? "";
    halves[longest] = fittingPrefix(half, Math.floor(half.length * 0.9), halfTokens, own);
    query = halves.join(queryJoiner);
  }
  return query;
}

export function selectPassages(query: Float32Array, snapshot: KnowledgeSnapshot, minScore: number): KnowledgePassage[] {
  const scored = snapshot.passages.map((passage, index) => ({ passage, score: dot(query, snapshot.vectors.subarray(index * embeddingDimensions, (index + 1) * embeddingDimensions)) }));
  return relativeCutoff(scored, cutoffDelta)
    .filter((candidate) => candidate.score >= minScore)
    .slice(0, maxRetrievedPassages)
    .map((candidate) => candidate.passage);
}

/*
 * A semaphore of max slots whose waiters give up at their deadline: a slot
 * freed goes to the oldest waiter, and a waiter's timer, which may fire a
 * little early, checks the monotonic clock and waits again for what is left
 * before it leaves the queue and answers false.
 */
function createLimiter(max: number): { acquire: (deadline: number) => Promise<boolean>; release: () => void } {
  let active = 0;
  const waiting: (() => void)[] = [];
  return {
    acquire: (deadline) => {
      if (active < max) {
        active += 1;
        return Promise.resolve(true);
      }
      return new Promise<boolean>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const grant = () => {
          clearTimeout(timer);
          resolve(true);
        };
        const expire = () => {
          const remaining = deadline - performance.now();
          if (remaining > 0) {
            timer = setTimeout(expire, Math.min(maxTimerMs, Math.ceil(remaining)));
            timer.unref();
            return;
          }
          waiting.splice(waiting.indexOf(grant), 1);
          resolve(false);
        };
        waiting.push(grant);
        expire();
      });
    },
    release: () => {
      const next = waiting.shift();
      if (next) {
        next();
        return;
      }
      active -= 1;
    },
  };
}

/*
 * The passages a Turn adds as reference material. Nothing is loaded for a
 * Knowledge Base that never changed, and nothing is embedded without
 * passages or query text. At most maxConcurrentQueries Turns load and embed
 * at once; the others wait without holding a Knowledge Base, and one whose
 * deadline passes while it waits gets nothing.
 */
export function createKnowledgeRetriever(cache: KnowledgeCache, embedder: Embedder, minScore: number): KnowledgeRetriever {
  const limiter = createLimiter(maxConcurrentQueries);
  return {
    retrieve: async (organizationID, assistantID, revision, entries, deadline) => {
      if (revision === 0 || !(await limiter.acquire(deadline))) {
        return [];
      }
      try {
        if (performance.now() >= deadline) {
          return [];
        }
        const snapshot = await cache.read(organizationID, assistantID, revision);
        if (snapshot.passages.length === 0) {
          return [];
        }
        const query = retrievalQuery(latestMessages(entries), await embedder.inputTokens(EmbedKind.Query));
        if (query.trim() === "" || performance.now() >= deadline) {
          return [];
        }
        const [vector] = await embedder.embed([query], EmbedKind.Query);
        if (!vector) {
          return [];
        }
        return selectPassages(vector, snapshot, minScore);
      } finally {
        limiter.release();
      }
    },
  };
}
