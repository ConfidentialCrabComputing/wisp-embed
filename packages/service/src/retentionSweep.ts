import { pendingOrganizationLifetimeDays } from "@usewisp/embed-protocol/onboarding";
import { minimumRetentionMinutes } from "./assistantDocument.js";
import { retentionPolicy } from "./assistants.js";
import { expiredAttachmentUsage } from "./attachmentUsage.js";
import { expiredDictationUsage } from "./dictationUsage.js";
import type pg from "pg";
import type { PoolOptions, Queryable } from "./database.js";
import { abandonedConversationBatch, deleteAbandonedConversations, expiredUnsentDocuments } from "./documentStore.js";
import type { LogSink } from "./log.js";
import type { Keyring } from "./rootKey.js";

export const sweepRoute = "retention sweep";

const expiredEnrollmentRequests = "DELETE FROM enrollment_requests WHERE created_at < now() - interval '15 minutes'";
const expiredPendingKeys = "DELETE FROM api_keys WHERE pending_until < now()";
const expiredOrganizationRequests = `DELETE FROM organizations WHERE approved_at IS NULL AND created_at < now() - make_interval(days => ${pendingOrganizationLifetimeDays})`;
export const sweepPoolOptions: PoolOptions = { max: 1, statementTimeoutMs: 120_000, queryTimeoutMs: 130_000 };
const batchSize = 500;
const statementTimedOut = "57014";

export type SweepOutcome = "internalError" | "storedDataIntegrity";

export type SweepDatabase = Queryable & Pick<pg.Pool, "connect">;

export interface RetentionSweeps {
  stop: () => Promise<void>;
}

const lastMessageOrCreation = "coalesce(last_message_at, created_at)";
const idleLongerThanMinutesInFirstValue = `${lastMessageOrCreation} < now() - make_interval(mins => $1)`;

/*
 * Gives way to other work between Assistants, since opening many sealed
 * documents back to back would hold up the Turns of this process. An
 * Assistant that cannot be read or whose deletions fail is reported and the
 * sweep goes on with the next one, so it never holds back the others.
 * Enrollment request IDs older than fifteen minutes can no longer stop a
 * replay, and a pending API key past its 24 hours can no longer be approved,
 * so the sweep deletes them for every Organization first. It also deletes
 * each Organization still pending approval after its 30 days, with all it holds,
 * the documents no message took within 15 minutes, and the Conversations an
 * upload created that hold neither a message nor a document after 15 minutes,
 * and the attachment bytes and dictation seconds of the UTC days before
 * yesterday.
 */
export async function sweepRetention(db: SweepDatabase, keyring: Keyring, report: (outcome: SweepOutcome) => void): Promise<void> {
  await db.query(expiredEnrollmentRequests);
  await db.query(expiredPendingKeys);
  await db.query(expiredOrganizationRequests);
  await db.query(expiredUnsentDocuments);
  await db.query(expiredAttachmentUsage);
  await db.query(expiredDictationUsage);
  while ((await deleteAbandonedConversations(db)) === abandonedConversationBatch) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const candidates = await db.query<{ assistant_id: string }>(
    `SELECT a.assistant_id FROM assistants a WHERE EXISTS (SELECT 1 FROM conversations c WHERE c.assistant_id = a.assistant_id AND ${idleLongerThanMinutesInFirstValue})`,
    [minimumRetentionMinutes],
  );
  for (const { assistant_id: assistantID } of candidates.rows) {
    await new Promise((resolve) => setImmediate(resolve));
    await sweepAssistant(db, keyring, assistantID, report).catch(() => report("internalError"));
  }
}

async function sweepAssistant(db: Queryable, keyring: Keyring, assistantID: string, report: (outcome: SweepOutcome) => void): Promise<void> {
  const policy = await retentionPolicy(db, keyring, assistantID);
  if (policy === undefined) {
    return;
  }
  if ("unreadable" in policy) {
    report("storedDataIntegrity");
    return;
  }
  await deleteIdleConversations(db, assistantID, policy.retentionMinutes);
}

/*
 * Deletes the oldest first, in batches until one comes back short. A batch
 * PostgreSQL cancels for its statement timeout is retried at half the size,
 * so a Conversation heavy with images slows its Assistant's deletions instead
 * of stopping them for good. A single Conversation still over the timeout
 * fails them; the Assistant's newer Conversations wait for a later sweep.
 */
async function deleteIdleConversations(db: Queryable, assistantID: string, retentionMinutes: number): Promise<void> {
  let limit = batchSize;
  for (;;) {
    try {
      const result = await db.query(
        `DELETE FROM conversations WHERE conversation_key IN (
           SELECT conversation_key FROM conversations WHERE assistant_id = $2 AND ${idleLongerThanMinutesInFirstValue}
            ORDER BY ${lastMessageOrCreation} LIMIT $3 FOR UPDATE SKIP LOCKED)`,
        [retentionMinutes, assistantID, limit],
      );
      if ((result.rowCount ?? 0) < limit) {
        return;
      }
    } catch (error) {
      if ((error as { code?: string }).code !== statementTimedOut || limit === 1) {
        throw error;
      }
      limit = Math.ceil(limit / 2);
    }
  }
}

/*
 * Sweeps at once, then every intervalMs from the start of the previous
 * sweep, or right after it when it took longer, so two sweeps of one process
 * never overlap. Each outcome a sweep met is logged once, content-free, and
 * the next sweep tries again. stop() ends the schedule and waits for a
 * running sweep.
 */
export function startRetentionSweeps(db: SweepDatabase, keyring: Keyring, intervalMs: number, log: LogSink): RetentionSweeps {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> = Promise.resolve();
  const sweep = async () => {
    const started = performance.now();
    const outcomes = new Set<SweepOutcome>();
    try {
      await sweepRetention(db, keyring, (outcome) => outcomes.add(outcome));
    } catch {
      outcomes.add("internalError");
    }
    for (const outcome of outcomes) {
      log({ route: sweepRoute, status: 500, durationMs: Math.round(performance.now() - started), outcome });
    }
    if (!stopped) {
      timer = setTimeout(() => {
        running = sweep();
      }, Math.max(0, intervalMs - (performance.now() - started)));
    }
  };
  running = sweep();
  return {
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
