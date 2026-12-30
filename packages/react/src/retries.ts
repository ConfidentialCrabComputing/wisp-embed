import { RequestFailed } from "@usewisp/embed-sdk/transport";

export const pollMs = 2_000;

export const maxBackoffMs = 30_000;

export function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const stop = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", stop, { once: true });
  });
}


const retryableReasons: readonly string[] = ["busy", "channelFailed", "requestRejected", "responseLost", "streamBroken"];

export function isRetryable(error: unknown): boolean {
  return error instanceof RequestFailed && (retryableReasons.includes(error.reason) || (error.reason === "refused" && (error.httpStatus ?? 0) >= 500));
}

export function isMissing(error: unknown): boolean {
  return error instanceof RequestFailed && error.httpStatus === 404;
}
