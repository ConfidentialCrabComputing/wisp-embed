import type pg from "pg";
import type { LedgerConnections } from "./ledgerConnections.js";
import { ledgerStatementMs } from "./ledgerConnections.js";
import { dropOtherDays, settleSeconds, takeSecondsOn } from "./dictationUsage.js";
import type { SecondsGrant } from "./dictationUsage.js";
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
  limit: () => number | undefined;
}

interface Segment {
  day: string;
  seconds: number;
}

const takeAttempts = 3;

/*
 * The ledger of a realtime dictation under its Assistant's daily allowance
 * of seconds. Before the ledger reserves audio, the dictation takes the
 * whole seconds it needs from the allowance, as one absolute total per UTC
 * day, and reserves only the audio granted, so the last seconds left are
 * used and a reservation tried again counts once. A dictation that runs
 * past midnight keeps one total per day, in order. Audio forwarded while no
 * limit was set is not counted; audio forwarded under a limit set after its
 * reservation is taken at the close. Its close closes the ledger at once
 * and, beside it, stops a reservation under way, waits for the end of every
 * write it gave up on, and then sets each day's total to the seconds
 * forwarded in it, also when the ledger's close fails; after a take whose
 * result is unknown, it sets every day of the dictation, and the days it
 * does not know to zero. When that write fails, the hold stays. Without a
 * limit it reserves as asked and takes nothing.
 */
export function withAllowance(inner: DictationLedger, options: AllowanceOptions): AllowanceLedger {
  const segments: Segment[] = [];
  let reservedMs = 0;
  let freeMs = 0;
  let forwardedSoFarMs = 0;
  let limited = false;
  let uncertain = false;
  let closed = false;
  let reserving: Promise<unknown> = Promise.resolve();
  const backendsEnding: Promise<void>[] = [];

  const heldOutside = (day: string) => segments.filter((segment) => segment.day !== day).reduce((total, segment) => total + segment.seconds, 0);

  const run = <T>(work: (client: pg.PoolClient) => Promise<T>) => options.connections.run(work, ledgerStatementMs, (ended) => void backendsEnding.push(ended));

  const requestFor = (wanted: (day: string) => number, limit: number) => ({ organizationID: options.scope.organizationID, assistantID: options.scope.assistantID, operationID: options.acceptanceID, wanted, least: 0, limit });

  const startLimit = () => {
    freeMs = Math.max(0, forwardedSoFarMs - (heldOutside("") * 1000));
    limited = true;
  };

  const take = async (wanted: (day: string) => number, limit: number): Promise<SecondsGrant> => {
    const request = requestFor(wanted, limit);
    let failure: unknown;
    for (let attempt = 0; attempt < takeAttempts && !closed; attempt += 1) {
      try {
        return await run((client) => takeSecondsOn(client, request));
      } catch (error) {
        uncertain = true;
        failure = error;
      }
    }
    throw failure ?? new Error("The dictation closed");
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
    const limit = options.limit();
    if (limit === undefined) {
      await inner.reserve(throughMs);
      reservedMs = Math.max(reservedMs, throughMs);
      limited = false;
      return { throughMs };
    }
    if (!limited) {
      startLimit();
    }
    const wantedSeconds = Math.ceil(Math.max(0, throughMs - freeMs) / 1000);
    const grant = await take((day) => Math.max(0, wantedSeconds - heldOutside(day)), limit);
    keep(grant);
    if (closed) {
      return { throughMs: reservedMs };
    }
    const grantedMs = Math.min(throughMs, freeMs + (heldOutside(grant.day) + grant.granted) * 1000);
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

  const takeUncovered = async (forwardedSeconds: number) => {
    const limit = options.limit();
    if (!limited || limit === undefined || forwardedSeconds <= heldOutside("")) {
      return;
    }
    const request = requestFor((day) => Math.max(0, forwardedSeconds - heldOutside(day)), limit);
    await run((client) => takeSecondsOn(client, request)).then(keep, () => undefined);
  };

  const settle = async (forwardedMs: number) => {
    let start = 0;
    const forwardedSeconds = Math.ceil(Math.max(0, forwardedMs - freeMs) / 1000);
    await takeUncovered(forwardedSeconds);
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

  const forwarded = (forwardedMs: number) => {
    if (!limited && options.limit() !== undefined) {
      startLimit();
    }
    forwardedSoFarMs = forwardedMs;
    inner.forwarded(forwardedMs);
  };

  return { reserve, forwarded, close };
}
