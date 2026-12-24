import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

interface Refresh {
  epoch: number;
  refresh: () => void;
}

const returnGapMs = 2000;

const RefreshContext = createContext<Refresh>({
  epoch: 0,
  refresh: () => undefined,
});

/*
 * Counts the reasons to read the screens again: the person comes back to the
 * page (the tab shows again or the window takes the focus), or selects
 * Refresh. A return within two seconds of the last one counts once, because
 * the browser fires both events for one return.
 */
export function RefreshProvider({ children }: { children: ReactNode }) {
  const [epoch, setEpoch] = useState(0);
  const lastReturn = useRef(0);
  useEffect(() => {
    function returned(): void {
      if (document.visibilityState !== "visible") {
        return;
      }
      const now = Date.now();
      if (now - lastReturn.current < returnGapMs) {
        return;
      }
      lastReturn.current = now;
      setEpoch((value) => value + 1);
    }
    window.addEventListener("focus", returned);
    document.addEventListener("visibilitychange", returned);
    return () => {
      window.removeEventListener("focus", returned);
      document.removeEventListener("visibilitychange", returned);
    };
  }, []);
  return (
    <RefreshContext
      value={{ epoch, refresh: () => setEpoch((value) => value + 1) }}
    >
      {children}
    </RefreshContext>
  );
}

export function useRefreshEpoch(): number {
  return useContext(RefreshContext).epoch;
}

/*
 * Runs read each time the screens must be read again, but not on the first
 * render: the screen's own first load does that.
 */
export function useOnRefresh(read: () => void): void {
  const epoch = useRefreshEpoch();
  const first = useRef(epoch);
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    if (epoch !== first.current) {
      latest.current();
    }
  }, [epoch]);
}

export function useRefresh(): () => void {
  return useContext(RefreshContext).refresh;
}

export function RefreshButton() {
  const { refresh } = useContext(RefreshContext);
  return (
    <button type="button" className="plain-button" onClick={refresh}>
      Refresh
    </button>
  );
}
