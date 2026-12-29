export interface RecentKeys {
  has: (key: string) => boolean;
  add: (key: string) => void;
}

/*
 * The keys added within the last `lifetimeMs`, at most `limit` of them; past
 * the limit, the key added first is dropped.
 */
export function createRecentKeys(limit: number, lifetimeMs: number, now: () => number = () => performance.now()): RecentKeys {
  const addedAt = new Map<string, number>();
  return {
    has: (key) => {
      const at = addedAt.get(key);
      if (at === undefined) {
        return false;
      }
      if (now() - at < lifetimeMs) {
        return true;
      }
      addedAt.delete(key);
      return false;
    },
    add: (key) => {
      addedAt.delete(key);
      addedAt.set(key, now());
      if (addedAt.size > limit) {
        addedAt.delete(addedAt.keys().next().value ?? key);
      }
    },
  };
}
