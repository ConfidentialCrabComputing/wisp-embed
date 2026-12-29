export interface RecentMap<T> {
  get: (key: string) => T | undefined;
  set: (key: string, value: T) => void;
}

/*
 * The entries set within the last `lifetimeMs`, at most `limit` of them;
 * past the limit, the entry set first is dropped.
 */
export function createRecentMap<T>(limit: number, lifetimeMs: number, now: () => number = () => performance.now()): RecentMap<T> {
  const entries = new Map<string, { value: T; setAt: number }>();
  return {
    get: (key) => {
      const entry = entries.get(key);
      if (entry === undefined) {
        return undefined;
      }
      if (now() - entry.setAt < lifetimeMs) {
        return entry.value;
      }
      entries.delete(key);
      return undefined;
    },
    set: (key, value) => {
      entries.delete(key);
      entries.set(key, { value, setAt: now() });
      if (entries.size > limit) {
        entries.delete(entries.keys().next().value ?? key);
      }
    },
  };
}
