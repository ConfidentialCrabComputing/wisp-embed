/*
 * Remembers small things for this visit: they follow the End User from page
 * to page and leave with the tab, so that the next person on a shared
 * computer finds nothing. Without storage, nothing is remembered.
 */
export const tabMemory = {
  read: (key: string): string | undefined => {
    try {
      return sessionStorage.getItem(key) ?? undefined;
    } catch {
      return undefined;
    }
  },
  write: (key: string, value: string | undefined): void => {
    try {
      if (value === undefined) {
        sessionStorage.removeItem(key);
        return;
      }
      sessionStorage.setItem(key, value);
    } catch {
      return;
    }
  },
};
