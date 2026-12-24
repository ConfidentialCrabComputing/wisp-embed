/** Nobody knows yet whether the other system did what was asked. Asking again with the same ID is safe. */
export class Unconfirmed extends Error {}

/** Another system that holds part of the same data. Everything that reads or changes this back office goes through it, so both always agree. */
export interface ShopLink {
  /** Whether the two were ever tied. Before that, this back office lives on its own data. */
  tied: () => boolean;
  connected: () => boolean;
  /** Takes in what changed there. When it does not answer, the last known data stays. */
  refresh: () => Promise<void>;
  /** Runs one change here, then writes it there. When it is refused there, it is taken back here. */
  change: <T>(author: string, work: () => T) => Promise<T>;
  reset: () => Promise<void>;
}
