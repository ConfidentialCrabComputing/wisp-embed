import { createHmac, randomBytes } from "node:crypto";
import type { LedgerConnections } from "./ledgerConnections.js";
import { LedgerClosed, ledgerStatementMs } from "./ledgerConnections.js";
import type { UsageScope } from "./usageLedger.js";

export interface DictationLedger {
  reserve: (throughMs: number) => Promise<void>;
  forwarded: (forwardedMs: number) => void;
  close: (forwardedMs: number) => Promise<void>;
}

export interface LedgerIdentity {
  scope: UsageScope;
  modelID: string;
  dictationKey: string;
  acceptanceID: string;
}

interface HourRow {
  hour: number;
  rowID: string;
  startMs: number;
  endMs: number;
  closing: boolean;
}

const hourMs = 3_600_000;
const reserveRetryMs = 3_000;
const retryPauseMs = 200;
const closeAttempts = 12;
const closePauseMs = 5_000;

const reserveStatement = `WITH candidates (hour, row_id, seconds) AS (VALUES ($1::timestamptz, $2::uuid, $3::numeric), ($4::timestamptz, $5::uuid, $6::numeric), ($7::timestamptz, $8::uuid, $9::numeric)),
  picked AS (SELECT * FROM candidates WHERE hour = date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
INSERT INTO usage_records (turn_id, kind, attempt, organization_id, assistant_id, end_user_hash, usage_group_hash, model_id, input_tokens, cached_input_tokens, output_tokens, estimated, seconds)
SELECT row_id, 'dictation', 0, $10, $11, $12, $13, $14, 0, 0, 0, false, seconds FROM picked
ON CONFLICT (turn_id, kind, attempt) DO UPDATE SET seconds = GREATEST(usage_records.seconds, EXCLUDED.seconds)
RETURNING turn_id AS "rowID"`;

const closeStatement = "UPDATE usage_records SET seconds = $2::numeric WHERE turn_id = $1 AND kind = 'dictation' AND attempt = 0";

export function secondsText(ms: number): string {
  return `${Math.floor(ms / 1000)}.${String(ms % 1000).padStart(3, "0")}`;
}

function rowIDOf(hashKey: Buffer, identity: LedgerIdentity, hour: number): string {
  const digest = createHmac("sha256", hashKey).update(`${identity.dictationKey}|${identity.acceptanceID}|${new Date(hour).toISOString()}`).digest();
  digest[6] = ((digest[6] ?? 0) & 0x0f) | 0x80;
  digest[8] = ((digest[8] ?? 0) & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref());
}

/*
 * The ledger rows of one realtime dictation: one per hour of the database
 * clock in which its audio was reserved, each ID a keyed hash of the
 * dictation, its acceptance and the hour under a key fixed here for the life
 * of the dictation. A reservation sends the row and total it would write for
 * the hour before the one this clock expects, that hour and the next, and the
 * statement keeps the database's hour; a total only grows (GREATEST). Audio
 * counts in the hour of its reservation. A row that stops taking audio, at a
 * new hour or at the end, gets its exact total once every write given up on
 * it has ended on the server; that closing write is tried again later and
 * never fails the dictation; it stops once the ledger pool is closed. A
 * reservation that fails or takes over 2 seconds is tried again for 3 more
 * seconds, then throws; any row it may have written without an answer gets
 * the exact total 0 at the end, unless a later reservation took that hour.
 * close() stops the retries and waits for the reservation in progress, so its
 * total never lands after the exact one.
 */
export function createDictationLedger(connections: LedgerConnections, identity: LedgerIdentity, now: () => number = Date.now): DictationLedger {
  const hashKey = randomBytes(32);
  const rows: HourRow[] = [];
  const backendsEnding: Promise<void>[] = [];
  const closings: Promise<void>[] = [];
  const uncertainHours = new Set<number>();
  let closed = false;
  let reserving: Promise<unknown> = Promise.resolve();
  const reservedMs = () => rows.at(-1)?.endMs ?? 0;
  const onGivenUp = (ended: Promise<void>) => {
    backendsEnding.push(ended);
  };

  const candidate = (hour: number, addedMs: number): [string, string, string] => {
    const row = rows.find((existing) => existing.hour === hour);
    let totalMs = addedMs;
    if (row) {
      totalMs += row.endMs - row.startMs;
    }
    return [new Date(hour).toISOString(), row?.rowID ?? rowIDOf(hashKey, identity, hour), secondsText(totalMs)];
  };

  const writeReservation = async (throughMs: number, hours: number[]): Promise<number> => {
    const values = hours.flatMap((hour) => candidate(hour, throughMs - reservedMs()));
    const { scope } = identity;
    const returned = await connections.run(
      (client) => client.query<{ rowID: string }>(reserveStatement, [...values, scope.organizationID, scope.assistantID, scope.endUserHash, scope.usageGroupHash, identity.modelID]),
      ledgerStatementMs,
      onGivenUp,
    );
    const rowID = returned.rows[0]?.rowID;
    const hour = hours.find((each, index) => values[index * 3 + 1] === rowID);
    if (hour === undefined) {
      throw new Error("The database clock picked no candidate hour");
    }
    return hour;
  };

  const closeRow = (row: HourRow, exactMs: number) => {
    row.closing = true;
    const closing = (async () => {
      await Promise.all(backendsEnding);
      for (let attempt = 1; attempt <= closeAttempts; attempt += 1) {
        try {
          await connections.run((client) => client.query(closeStatement, [row.rowID, secondsText(exactMs)]), ledgerStatementMs, onGivenUp);
          return;
        } catch (error) {
          if (error instanceof LedgerClosed) {
            return;
          }
          await Promise.all(backendsEnding);
          await pause(closePauseMs);
        }
      }
    })();
    closings.push(closing);
  };

  const reserveRows = async (throughMs: number) => {
    let firstFailure: number | undefined;
    for (;;) {
      const expected = Math.floor(now() / hourMs) * hourMs;
      const hours = [expected - hourMs, expected, expected + hourMs];
      try {
        const hour = await writeReservation(throughMs, hours);
        const last = rows.at(-1);
        if (last && last.hour === hour) {
          last.endMs = throughMs;
          return;
        }
        rows.push({ hour, rowID: rowIDOf(hashKey, identity, hour), startMs: reservedMs(), endMs: throughMs, closing: false });
        return;
      } catch (error) {
        for (const hour of hours) {
          uncertainHours.add(hour);
        }
        firstFailure ??= now();
        if (closed || now() - firstFailure >= reserveRetryMs) {
          throw error;
        }
        await pause(retryPauseMs);
      }
    }
  };

  const reserve = (throughMs: number) => {
    const attempt = reserveRows(throughMs);
    reserving = attempt.catch(() => undefined);
    return attempt;
  };

  const forwarded = (forwardedMs: number) => {
    for (const row of rows.slice(0, -1)) {
      if (!row.closing && forwardedMs >= row.endMs) {
        closeRow(row, row.endMs - row.startMs);
      }
    }
  };

  const close = async (forwardedMs: number) => {
    closed = true;
    await reserving;
    for (const row of rows) {
      if (!row.closing) {
        closeRow(row, Math.min(Math.max(forwardedMs, row.startMs), row.endMs) - row.startMs);
      }
    }
    for (const hour of uncertainHours) {
      if (!rows.some((row) => row.hour === hour)) {
        closeRow({ hour, rowID: rowIDOf(hashKey, identity, hour), startMs: 0, endMs: 0, closing: false }, 0);
      }
    }
    await Promise.all(closings);
  };

  return { reserve, forwarded, close };
}
