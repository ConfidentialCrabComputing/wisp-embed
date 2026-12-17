import type { TurnTimings } from "@usewisp/embed-protocol/turn";
import type { UsageMeter } from "./usageMeter.js";

const minSpeedWindowMs = 100;

function elapsedMs(from: number, to: number): number {
  return Math.max(0, Math.round(to - from));
}

/*
 * The timings of the model call that answered a Turn: the wait from the
 * Turn's acceptance to the request sent to the provider that answered, the
 * time from that request to the first reasoning, text or tool call delta, and
 * the reported output tokens per second from that delta to the last one, left
 * out below 100 ms, where output sent in one chunk gives a meaningless speed.
 */
export function turnTimings(meter: UsageMeter | undefined, acceptedAt: number): TurnTimings | undefined {
  if (!meter?.providerID || meter.requestedAt === undefined) {
    return undefined;
  }
  const timings: TurnTimings = { providerID: meter.providerID, waitMs: elapsedMs(acceptedAt, meter.requestedAt) };
  if (meter.firstTokenAt === undefined) {
    return timings;
  }
  timings.firstTokenMs = elapsedMs(meter.requestedAt, meter.firstTokenAt);
  const windowMs = (meter.lastTokenAt ?? meter.firstTokenAt) - meter.firstTokenAt;
  if (meter.reported && windowMs >= minSpeedWindowMs) {
    const perSecond = (meter.reported.outputTokens * 1000) / windowMs;
    timings.outputTokensPerSecond = Math.round(perSecond * 10) / 10;
  }
  return timings;
}
