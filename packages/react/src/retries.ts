import { RequestFailed } from "@usewisp/embed-sdk/transport";

export const pollMs = 2_000;

export const maxBackoffMs = 30_000;

export function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}


const retryableReasons: readonly string[] = ["busy", "channelFailed", "requestRejected", "responseLost", "streamBroken"];

export function isRetryable(error: unknown): boolean {
  return error instanceof RequestFailed && (retryableReasons.includes(error.reason) || (error.reason === "refused" && (error.httpStatus ?? 0) >= 500));
}

export function isMissing(error: unknown): boolean {
  return error instanceof RequestFailed && error.httpStatus === 404;
}
