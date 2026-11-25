import { useSyncExternalStore } from "react";

export interface PendingConfirmation {
  invoiceNumber: string;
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

export function usePendingConfirmation(invoiceNumber: string): PendingConfirmation | undefined {
  return useSyncExternalStore(subscribe, () => pending.find((entry) => entry.invoiceNumber === invoiceNumber));
}

export function askConfirmation(invoiceNumber: string, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const settle = (approved: boolean) => {
      signal.removeEventListener("abort", onAbort);
      publish(pending.filter((entry) => entry !== confirmation));
      resolve(approved);
    };
    const onAbort = () => settle(false);
    const confirmation: PendingConfirmation = { invoiceNumber, approve: () => settle(true), decline: () => settle(false) };
    signal.addEventListener("abort", onAbort, { once: true });
    publish([...pending, confirmation]);
  });
}
