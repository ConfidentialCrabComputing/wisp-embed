import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

const slide = { duration: 220, easing: "cubic-bezier(0.23, 1, 0.32, 1)" };

function lessMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function slidingElements(root: HTMLElement | null): HTMLElement[] {
  if (!root) {
    return [];
  }
  return [...root.querySelectorAll<HTMLElement>("[data-slide]")].filter(
    (element) => !element.hidden,
  );
}

function slideName(element: HTMLElement): string {
  return element.dataset.slide ?? "";
}

function clipFromLeft(width: number): string {
  return `inset(0 0 0 ${width}px round 24px)`;
}

function reveal(element: HTMLElement, width: number): Animation {
  for (const animation of element.getAnimations()) {
    if ("animationName" in animation) {
      animation.cancel();
    }
  }
  return element.animate(
    [{ clipPath: clipFromLeft(width) }, { clipPath: clipFromLeft(0) }],
    slide,
  );
}

function conceal(element: HTMLElement, width: number): Animation {
  return element.animate(
    [{ clipPath: clipFromLeft(0) }, { clipPath: clipFromLeft(width) }],
    { ...slide, fill: "forwards" },
  );
}

/*
 * Animates the [data-slide] elements when the layout changes. Call measure()
 * just before the state change: the next layout effect compares each measured
 * position with the new one. A measured element slides from its old place. A
 * new element that does not float is revealed from the old right edge of the
 * menu, and an element marked data-leaving is hidden towards the new right
 * edge of the menu, so that a panel always follows the edge of the menu. A new
 * change cancels the running animations and starts from where the elements
 * are on screen.
 */
export function usePageSlide(layout: string) {
  const root = useRef<HTMLDivElement>(null);
  const first = useRef<Map<string, DOMRect>>(undefined);
  const running = useRef<Animation[]>([]);

  useLayoutEffect(() => {
    const from = first.current;
    first.current = undefined;
    if (!from) {
      return;
    }
    for (const animation of running.current) {
      animation.cancel();
    }
    running.current = [];
    if (lessMotion()) {
      return;
    }
    const elements = slidingElements(root.current);
    const menu = elements.find((element) => slideName(element) === "menu");
    const menuBefore = from.get("menu")?.right ?? 0;
    const menuNow = menu?.getBoundingClientRect().right ?? 0;
    for (const element of elements) {
      const before = from.get(slideName(element));
      const left = element.getBoundingClientRect().left;
      if (element.dataset.leaving !== undefined) {
        if (menuNow > left) {
          running.current.push(conceal(element, menuNow - left));
        }
        continue;
      }
      if (!before) {
        const floating = getComputedStyle(element).position === "fixed";
        if (menuBefore > left && !floating) {
          running.current.push(reveal(element, menuBefore - left));
        }
        continue;
      }
      const offset = before.left - left;
      if (offset !== 0) {
        running.current.push(
          element.animate(
            [{ transform: `translateX(${offset}px)` }, { transform: "none" }],
            slide,
          ),
        );
      }
    }
  }, [layout]);

  const measure = useCallback(() => {
    first.current = new Map(
      slidingElements(root.current).map((element) => [
        slideName(element),
        element.getBoundingClientRect(),
      ]),
    );
  }, []);

  return { root, measure };
}

export function useSlideHold<T>() {
  const [held, setHeld] = useState<T>();
  const timer = useRef<number>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const release = useCallback(() => {
    window.clearTimeout(timer.current);
    setHeld(undefined);
  }, []);

  const hold = useCallback(
    (value: T) => {
      if (lessMotion()) {
        release();
        return;
      }
      setHeld(value);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(
        () => setHeld(undefined),
        slide.duration,
      );
    },
    [release],
  );

  return { held, hold, release };
}
