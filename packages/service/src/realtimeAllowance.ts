import type pg from "pg";
import type { LedgerConnections } from "./ledgerConnections.js";
import { LedgerClosed, ledgerStatementMs } from "./ledgerConnections.js";
import { dropOtherDays, settleSeconds, takeSecondsOn } from "./dictationUsage.js";
import type { SecondsGrant } from "./dictationUsage.js";
import { pause, reserveRetryMs, retryPauseMs } from "./realtimeLedger.js";
import type { DictationLedger } from "./realtimeLedger.js";
import type { UsageScope } from "./usageLedger.js";

export interface Reserved {
  throughMs: number;
  retryAt?: string;
}

export interface AllowanceLedger {
  reserve: (throughMs: number) => Promise<Reserved>;
  forwarded: (forwardedMs: number) => void;
  close: (forwardedMs: number) => Promise<void>;
}

export interface AllowanceOptions {
  connections: LedgerConnections;
  scope: UsageScope;
  acceptanceID: string;
  limit: number | undefined;
}

interface Segment {
  day: string;
  seconds: number;
}

/*
 * The ledger of a realtime dictation under its Assistant's daily allowance
 * of seconds, as the allowance was set when the dictation was accepted; a
 * later change applies to the next dictations, while the seconds left stay
 * shared and are read again at every reservation. Before the ledger
 * reserves audio, the dictation takes the whole seconds it needs from the
 * allowance, as one absolute total per UTC day, and reserves only the audio
 * granted, so the last seconds left are used and a reservation tried again
 * counts once. A take that fails is tried again every 200 ms until 3
 * seconds after its first failure, like the ledger's reservation, and not
 * at all once the ledger pool has closed. Each hold counts on the UTC day it was taken: a dictation
 * that runs past midnight keeps one total per day, in the order of its
 * holds, and audio held before midnight but forwarded after it stays on the
 * day before. Its close closes the ledger at once and, beside it, stops a
 * reservation under way, waits for the end of every write it gave up on,
 * and then gives back the seconds held but not forwarded, from the last
 * hold, also when the ledger's close fails; after a take whose result is
 * unknown, it sets every day of the dictation, and the days it does not
 * know to zero. When that write fails, the hold stays. Without a limit it
 * reserves as asked and takes nothing.
 */
export function withAllowance(inner: DictationLedger, options: AllowanceOptions): AllowanceLedger {
  const limit = options.limit;
  if (limit === undefined) {
    const reserveAll = async (throughMs: number): Promise<Reserved> => {
      await inner.reserve(throughMs);
      return { throughMs };
    };
    return { reserve: reserveAll, forwarded: (forwardedMs) => inner.forwarded(forwardedMs), close: (forwardedMs) => inner.close(forwardedMs) };
  }
  const segments: Segment[] = [];
  let reservedMs = 0;
  let uncertain = false;
  let closed = false;
  let reserving: Promise<unknown> = Promise.resolve();
  const backendsEnding: Promise<void>[] = [];

  const heldOutside = (day: string) => segments.filter((segment) => segment.day !== day).reduce((total, segment) => total + segment.seconds, 0);

  const run = <T>(work: (client: pg.PoolClient) => Promise<T>, timeoutMs = ledgerStatementMs) => options.connections.run(work, timeoutMs, (ended) => void backendsEnding.push(ended));

  const take = async (wanted: (day: string) => number): Promise<SecondsGrant> => {
    const request = { organizationID: options.scope.organizationID, assistantID: options.scope.assistantID, operationID: options.acceptanceID, wanted, least: 0, limit };
    if (closed) {
      throw new Error("The dictation closed");
    }
    let deadline: number | undefined;
    for (;;) {
      let timeoutMs = ledgerStatementMs;
      if (deadline !== undefined) {
        timeoutMs = Math.min(ledgerStatementMs, deadline - Date.now());
      }
      try {
        return await run((client) => takeSecondsOn(client, request), timeoutMs);
      } catch (error) {
        if (error instanceof LedgerClosed) {
          throw error;
        }
        uncertain = true;
        deadline ??= Date.now() + reserveRetryMs;
        if (closed || deadline - Date.now() <= retryPauseMs) {
          throw error;
        }
        await pause(retryPauseMs);
        if (closed || deadline - Date.now() <= 0) {
          throw error;
        }
      }
    }
  };

  const keep = (grant: SecondsGrant) => {
    const segment = segments.find((each) => each.day === grant.day);
    if (segment) {
      segment.seconds = Math.max(segment.seconds, grant.granted);
      return;
    }
    segments.push({ day: grant.day, seconds: grant.granted });
  };

  const reserveNow = async (throughMs: number): Promise<Reserved> => {
    const wantedSeconds = Math.ceil(throughMs / 1000);
    const grant = await take((day) => Math.max(0, wantedSeconds - heldOutside(day)));
    keep(grant);
    if (closed) {
      return { throughMs: reservedMs };
    }
    const grantedMs = Math.min(throughMs, (heldOutside(grant.day) + grant.granted) * 1000);
    if (grantedMs > reservedMs) {
      await inner.reserve(grantedMs);
      reservedMs = grantedMs;
    }
    if (grantedMs < throughMs) {
      return { throughMs: grantedMs, retryAt: grant.retryAt };
    }
    return { throughMs: grantedMs };
  };

  const reserve = (throughMs: number) => {
    const reserved = reserveNow(throughMs);
    reserving = reserved.catch(() => undefined);
    return reserved;
  };

  const settle = async (forwardedMs: number) => {
    let start = 0;
    const forwardedSeconds = Math.ceil(forwardedMs / 1000);
    const settlings = segments.map((segment) => {
      const used = Math.min(segment.seconds, Math.max(0, forwardedSeconds - start));
      start += segment.seconds;
      if (used === segment.seconds && !uncertain) {
        return Promise.resolve();
      }
      return run((client) => settleSeconds(client, options.acceptanceID, segment.day, used)).catch(() => undefined);
    });
    if (uncertain) {
      const days = segments.map((segment) => segment.day);
      settlings.push(run((client) => dropOtherDays(client, options.acceptanceID, days)).catch(() => undefined));
    }
    await Promise.all(settlings);
  };

  const settleAfterWrites = async (forwardedMs: number) => {
    await reserving;
    await Promise.all(backendsEnding);
    await settle(forwardedMs);
  };

  const close = async (forwardedMs: number) => {
    closed = true;
    const [closing] = await Promise.allSettled([inner.close(forwardedMs), settleAfterWrites(forwardedMs)]);
    if (closing.status === "rejected") {
      throw closing.reason;
    }
  };

  return { reserve, forwarded: (forwardedMs) => inner.forwarded(forwardedMs), close };
}
