import { tabMemory } from "../shared/tabMemory.js";

export interface SiteWatch {
  host: HTMLElement;
  follow: boolean;
  searchTarget: string;
  withSearch: () => boolean;
  isOpen: () => boolean;
  isPanelFocused: () => boolean;
  isModal: () => boolean;
  holdFocus: () => void;
  settle: () => void;
  refresh: () => void;
  lift: () => void;
  open: () => void;
  close: () => void;
  resized: () => void;
  narrow: MediaQueryList;
}

const settleDelayMs = 250;
const lookDelayMs = 500;
const stillDelayMs = 160;
const holdPauseMs = 250;
const liftDelaysMs = [600, 2_000, 5_000];
const openers = "[data-wisp-open]";
const writable = "input, textarea, select, [contenteditable]";
const teaserKey = "wispTeaserHidden";

export const hideTeaser = {
  hidden: (): boolean => tabMemory.read(teaserKey) !== undefined,
  hide: (): void => tabMemory.write(teaserKey, "1"),
};

function matches(target: EventTarget | null, selector: string): boolean {
  if (!(target instanceof Element) || selector === "") {
    return false;
  }
  try {
    return target.closest(selector) !== null;
  } catch {
    return false;
  }
}

function isWriting(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(writable) !== null;
}

/*
 * Keeps the widget in step with a site it knows nothing about: pages that
 * change without a load, banners that come and go, small windows whose
 * keyboard leaves no room, the site's own buttons that open the assistant,
 * and the keys. It measures the page only once it is still again. Returns
 * what stops all of it.
 */
export function watchSite(watch: SiteWatch): () => void {
  const abort = new AbortController();
  const { signal } = abort;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (work: () => void, delayMs: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      work();
    }, delayMs);
    timers.add(timer);
  };
  let settling = false;
  const settleSoon = () => {
    if (!settling) {
      settling = true;
      later(() => {
        settling = false;
        watch.settle();
      }, settleDelayMs);
    }
  };
  let looking = false;
  const lookSoon = () => {
    if (!looking) {
      looking = true;
      later(() => {
        looking = false;
        watch.refresh();
        watch.lift();
      }, lookDelayMs);
    }
  };
  let still: ReturnType<typeof setTimeout> | undefined;
  const liftWhenStill = () => {
    clearTimeout(still);
    still = setTimeout(watch.lift, stillDelayMs);
  };
  const observer = new MutationObserver((changes) => {
    if (!watch.host.isConnected || (watch.follow && changes.some((change) => !watch.host.contains(change.target)))) {
      settleSoon();
    }
    lookSoon();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  observer.observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ["content"] });
  window.addEventListener("popstate", lookSoon, { signal });

  document.addEventListener(
    "click",
    (event) => {
      if (matches(event.target, openers) || (watch.withSearch() && matches(event.target, watch.searchTarget))) {
        event.preventDefault();
        event.stopPropagation();
        watch.open();
        return;
      }
      later(watch.lift, 400);
    },
    { capture: true, signal },
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape" && !event.isComposing && watch.isOpen() && (watch.isModal() || watch.isPanelFocused())) {
        event.preventDefault();
        event.stopPropagation();
        watch.close();
      }
    },
    { capture: true, signal },
  );
  document.addEventListener(
    "keydown",
    (event) => {
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
      if (event.key === "/" && plain && watch.withSearch() && !event.defaultPrevented && !isWriting(event.target)) {
        event.preventDefault();
        watch.open();
      }
    },
    { signal },
  );
  const typing = (event: FocusEvent) => {
    const site = event.type === "focusin" && isWriting(event.target) && !watch.host.contains(event.target as Node);
    watch.host.toggleAttribute("data-typing", site && watch.narrow.matches);
  };
  document.addEventListener("focusin", typing, { signal });
  document.addEventListener("focusout", typing, { signal });
  let heldAt = -holdPauseMs;
  document.addEventListener(
    "focusin",
    (event) => {
      const now = performance.now();
      if (watch.isModal() && !watch.host.contains(event.target as Node) && now - heldAt > holdPauseMs) {
        heldAt = now;
        watch.holdFocus();
      }
    },
    { signal },
  );
  window.addEventListener("resize", liftWhenStill, { signal });
  document.addEventListener("scroll", liftWhenStill, { capture: true, passive: true, signal });
  window.addEventListener("scroll", () => watch.host.toggleAttribute("data-scrolled", window.scrollY > 40), { passive: true, signal });
  window.addEventListener("load", () => watch.settle(), { signal });
  watch.narrow.addEventListener("change", watch.resized, { signal });
  liftDelaysMs.forEach((delayMs) => later(watch.lift, delayMs));
  return () => {
    abort.abort();
    observer.disconnect();
    clearTimeout(still);
    timers.forEach(clearTimeout);
  };
}
