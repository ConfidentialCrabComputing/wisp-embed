export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const ownElement = "[data-wisp-widget]";
const candidates = "button, a[href], input[type='submit'], input[type='button'], [role='button']";
const maxActionHeight = 120;
const minButtonPadding = 8;
const gap = 8;

function meets(box: Box, other: Box): boolean {
  return box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top;
}

function grown(box: Box): Box {
  return { left: box.left - gap, right: box.right + gap, top: box.top - gap, bottom: box.bottom + gap };
}

function isEnabled(element: Element): boolean {
  return !element.matches(":disabled, [aria-disabled='true']") && element.closest("[inert]") === null;
}

function looksLikeButton(element: Element): boolean {
  if (!element.matches("a:not([role='button'])")) {
    return true;
  }
  if (element.matches("a[href^='tel:'], a[href^='mailto:']")) {
    return true;
  }
  const style = getComputedStyle(element);
  const filled = !/^(?:transparent|rgba\(.*, 0\)|)$/.test(style.backgroundColor) || style.backgroundImage.includes("gradient") || Number.parseFloat(style.borderTopWidth) > 0;
  return filled && Number.parseFloat(style.paddingLeft) >= minButtonPadding;
}

function isReachable(element: Element, box: Box, zone: Box): boolean {
  const x = (Math.max(box.left, zone.left, 0) + Math.min(box.right, zone.right, window.innerWidth)) / 2;
  const y = (Math.max(box.top, zone.top, 0) + Math.min(box.bottom, zone.bottom, window.innerHeight)) / 2;
  return document.elementsFromPoint(x, y).some((under) => under === element || element.contains(under));
}

/*
 * The buttons of the site that a press can reach inside one zone of the
 * window: enabled buttons, links drawn as buttons, and links to call or write. Large ones, such as a
 * whole card, stay usable beside the widget and are left out. It only reads,
 * and asks for styles only where the boxes meet.
 */
export function actionsIn(zone: Box): Box[] {
  const found: Box[] = [];
  for (const element of document.querySelectorAll(candidates)) {
    const box = element.getBoundingClientRect();
    if (box.width > 0 && box.height > 0 && box.height <= maxActionHeight && meets(box, zone) && !element.closest(ownElement) && isEnabled(element) && looksLikeButton(element) && isReachable(element, box, zone)) {
      found.push(box);
    }
  }
  return found;
}

/*
 * How far a box must rise so that it covers no action, starting from a first
 * rise: each action in the way sends it above that one. Undefined when
 * nothing is free below the highest place allowed.
 */
export function freeLift(rest: Box, first: number, actions: Box[], highest: number): number | undefined {
  let lift = first;
  while (lift <= highest) {
    const placed = grown({ ...rest, top: rest.top - lift, bottom: rest.bottom - lift });
    const inTheWay = actions.filter((action) => meets(action, placed));
    if (inTheWay.length === 0) {
      return lift;
    }
    lift = Math.ceil(rest.bottom + gap - Math.min(...inTheWay.map((action) => action.top))) + 1;
  }
  return undefined;
}

/** Whether the box covers an action of the site where it stands now. */
export function coversAction(box: Box): boolean {
  return actionsIn(box).length > 0;
}
