import { retryMaxSeconds } from "./channelConstants.js";

export function retryAtFrom(header: string | null, arrivedAt: number): number | undefined {
  if (header === null || !/^[0-9]+$/.test(header)) {
    return undefined;
  }
  return arrivedAt + Math.min(Number(header), retryMaxSeconds) * 1000;
}

export function retryAfterSeconds(retryAt: number, now: number): string {
  return String(Math.max(1, Math.ceil((retryAt - now) / 1000)));
}
