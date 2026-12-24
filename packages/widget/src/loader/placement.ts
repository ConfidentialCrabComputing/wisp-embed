import type { LauncherConfig } from "../shared/launcherConfig.js";

const ownElement = "[data-wisp-widget]";
const markedSpot = "[data-wisp-block]";
const purchaseForms = "form.cart, form[action*='/cart/add'], form[action*='add-to-cart'], [data-product-form]";
const contentEnd = "main article, main, [role='main'], article";
const maxLiftShare = 0.45;
const maxObstacleShare = 0.6;

export interface Spot {
  element: Element;
  place: InsertPosition;
}

function find(selector: string): Element | null {
  try {
    return document.querySelector(selector);
  } catch {
    return null;
  }
}

/*
 * Where the block goes: an element marked data-wisp-block, then the chosen
 * selector, and without a selector after a known purchase form or at the end
 * of the main content. No match means that the page has no place for it, and
 * the bubble takes over there. A Conversation that continues from another page
 * is not put at the end of the content, where nobody would see it.
 */
export function blockSpot(config: Pick<LauncherConfig, "blockTarget" | "blockPlace">, continued: boolean): Spot | undefined {
  const marked = find(markedSpot);
  if (marked) {
    return { element: marked, place: "beforeend" };
  }
  if (config.blockTarget) {
    const chosen = find(config.blockTarget);
    const places = { after: "afterend", before: "beforebegin", inside: "beforeend" } as const;
    return (chosen && { element: chosen, place: places[config.blockPlace] }) || undefined;
  }
  const form = find(purchaseForms);
  if (form) {
    return { element: form, place: "afterend" };
  }
  const content = !continued && find(contentEnd);
  return (content && { element: content, place: "beforeend" }) || undefined;
}

function pinnedAncestor(start: Element): Element | undefined {
  for (let node: Element | null = start; node && node !== document.body; node = node.parentElement) {
    if (["fixed", "sticky"].includes(getComputedStyle(node).position)) {
      return node;
    }
  }
  return undefined;
}

/*
 * How far a widget at the bottom of the window must rise to clear what the
 * site already keeps there, such as a cookie banner, a mobile menu or a buy
 * bar. It looks under a few points of the bottom edge, between left and
 * right, and ignores anything tall enough to be a dialog.
 */
export function bottomLift(left: number, right: number): number {
  const height = window.innerHeight;
  let lift = 0;
  for (const share of [0.1, 0.5, 0.9]) {
    const x = Math.min(window.innerWidth - 2, Math.max(1, left + (right - left) * share));
    for (const under of document.elementsFromPoint(x, height - 4)) {
      const pinned = !under.closest(ownElement) && pinnedAncestor(under);
      if (pinned) {
        const box = pinned.getBoundingClientRect();
        if (box.height < height * maxObstacleShare && box.bottom > height - 24) {
          lift = Math.max(lift, height - box.top);
        }
      }
    }
  }
  return Math.min(lift, height * maxLiftShare);
}
