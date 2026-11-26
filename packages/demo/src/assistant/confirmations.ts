import { useSyncExternalStore } from "react";

export interface PendingConfirmation {
  key: string;
  approve: () => void;
  decline: () => void;
}

let pending: PendingConfirmation[] = [];
const listeners = new Set<() => void>();

function publish(next: PendingConfirmation[]): void {
  pending = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePendingConfirmation(key: string | undefined): PendingConfirmation | undefined {
  return useSyncExternalStore(subscribe, () => pending.find((entry) => entry.key === key));
}

/* A tool handler waits here until the user approves or declines the card with this key. */
export function askConfirmation(key: string, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const settle = (approved: boolean) => {
      signal.removeEventListener("abort", onAbort);
      publish(pending.filter((entry) => entry !== confirmation));
      resolve(approved);
    };
    const onAbort = () => settle(false);
    const confirmation: PendingConfirmation = { key, approve: () => settle(true), decline: () => settle(false) };
    signal.addEventListener("abort", onAbort, { once: true });
    publish([...pending, confirmation]);
  });
}
