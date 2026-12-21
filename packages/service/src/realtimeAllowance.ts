import type { LedgerConnections } from "./ledgerConnections.js";
import { ledgerStatementMs } from "./ledgerConnections.js";
import { settleSeconds, takeSecondsOn } from "./dictationUsage.js";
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
 * past midnight keeps one total per day, in order. Its close waits for a
 * reservation under way, then sets each day's total to the seconds forwarded
 * in it, and keeps the hold when that write fails. Without a limit it
 * reserves as asked and takes nothing.
 */
export function withAllowance(inner: DictationLedger, options: AllowanceOptions): AllowanceLedger {
  const segments: Segment[] = [];
  let reservedMs = 0;
  let reserving: Promise<unknown> = Promise.resolve();

  const heldOutside = (day: string) => segments.filter((segment) => segment.day !== day).reduce((total, segment) => total + segment.seconds, 0);

  const take = async (wanted: (day: string) => number, limit: number): Promise<SecondsGrant> => {
    const request = { organizationID: options.scope.organizationID, assistantID: options.scope.assistantID, operationID: options.acceptanceID, wanted, least: 0, limit };
    let failure: unknown;
    for (let attempt = 0; attempt < takeAttempts; attempt += 1) {
      try {
        return await options.connections.run((client) => takeSecondsOn(client, request), ledgerStatementMs, () => undefined);
      } catch (error) {
        failure = error;
      }
    }
    throw failure;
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
      return { throughMs };
    }
    const wantedSeconds = Math.ceil(throughMs / 1000);
    const grant = await take((day) => Math.max(0, wantedSeconds - heldOutside(day)), limit);
    keep(grant);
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
      if (used === segment.seconds) {
        return Promise.resolve();
      }
      return options.connections.run((client) => settleSeconds(client, options.acceptanceID, segment.day, used), ledgerStatementMs, () => undefined).catch(() => undefined);
    });
    await Promise.all(settlings);
  };

  const close = async (forwardedMs: number) => {
    await reserving;
    try {
      await inner.close(forwardedMs);
    } finally {
      await settle(forwardedMs);
    }
  };

  return { reserve, forwarded: (forwardedMs) => inner.forwarded(forwardedMs), close };
}
