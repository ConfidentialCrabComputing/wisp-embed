import { panelOriginOf } from "@usewisp/embed-protocol/panelOrigin";
import type { FormatName } from "@usewisp/embed-protocol/themes";
import { sheetQuery } from "../shared/launcherConfig.js";
import { boundedFields, maxDraftCharacters, maxFrameHeight, questionsOf } from "../shared/messages.js";
import type { ContextFields, LoaderMessage, PanelMessage } from "../shared/messages.js";
import { tabMemory } from "../shared/tabMemory.js";
import { connectPanel } from "./bridge.js";
import type { Bridge } from "./bridge.js";
import { actionsIn, coversAction, freeLift } from "./clearance.js";
import type { Box } from "./clearance.js";
import { button, element } from "./drawing.js";
import { createEntry, teaserCard } from "./entry.js";
import type { Entry } from "./entry.js";
import type { LoaderOptions } from "./options.js";
import { pageActions, pointAt } from "./pageActions.js";
import type { PageMoves } from "./pageActions.js";
import { taggedQuestions } from "./pageQuestions.js";
import { isPrivatePage, readPage } from "./pageReader.js";
import { blockSpot, bottomLift } from "./placement.js";
import { createSelfTest } from "./selfTest.js";
import { createSiteTools } from "./siteTools.js";
import type { SiteTool } from "./siteTools.js";
import type { SelfTest } from "./selfTest.js";
import { applyStyles, paintHost } from "./styles.js";
import { loaderTexts } from "./texts.js";
import { hideTeaser, watchSite } from "./watchSite.js";
import type { SiteWatch } from "./watchSite.js";

export interface WispWidget {
  open: () => void;
  close: () => void;
  toggle: () => void;
  destroy: () => void;
  /** Takes the widget off a site that was disconnected, and forgets that it was open. */
  remove: () => void;
  sendMessage: (text: string) => void;
  setContext: (fields: Record<string, string | number | boolean>) => void;
  /** Replaces the suggested questions until the address changes; an empty list hides them. */
  setQuestions: (questions: string[]) => void;
  registerTool: (name: string, tool: SiteTool) => void;
}

const checkHash = "#wisp-check";
const teaserDelayMs = 2_500;
const leaveMs = 700;
const saidMs = 8_000;
const growMs = 260;
const lowest = 280;
const heightKey = "wispHeight";
const homeHeight = 540;
const fieldHeight = 400;
const edgeRoom = 12;
const maxResumes = 3;
const maxLiftShare = 0.6;
const dockedWidth = 400;
const dockedHeight = 560;

export function createWidget(options: LoaderOptions, onDestroy: () => void): WispWidget | undefined {
  const panelOrigin = panelOriginOf(__PANEL_BASE__, options.installationID);
  if (!panelOrigin) {
    return undefined;
  }
  const { config } = options;
  const texts = loaderTexts(options.locale);
  const host = document.createElement("wisp-widget");
  host.dataset.wispWidget = "";
  const shadow = host.attachShadow({ mode: "open" });
  applyStyles(shadow);
  paintHost(host, { ...config, ...options });
  const root = element("div");
  const entryBox = element("div", "entry");
  const layer = element("div", "layer");
  const backdrop = element("div", "backdrop");
  const frameBox = element("div", "frame");
  frameBox.hidden = true;
  frameBox.tabIndex = -1;
  frameBox.setAttribute("role", "dialog");
  frameBox.setAttribute("aria-label", texts.panel);
  const state = element("div", "state");
  layer.append(backdrop, frameBox);
  root.append(entryBox, layer);
  shadow.append(root);

  let format: FormatName | undefined;
  let entry: Entry | undefined;
  let shown = false;
  let quiet = false;
  let visit = { address: "", continued: false, resumes: 0 };
  let tall = false;
  let sized = false;
  let frameHeight = homeHeight;
  let bridge: Bridge | undefined;
  let connected = false;
  let waiting: LoaderMessage | undefined;
  let context: { fields: ContextFields; address: string } | undefined;
  let given: { questions: string[] | undefined; address: string } | undefined;
  let questions: string[] | undefined;
  let lifted = 0;
  let docked: "left" | "right" = "right";
  let selfTest: SelfTest | undefined;

  const openKey = `wispOpen:${options.installationID}`;
  const showKey = "wispShow";
  const saidKey = "wispSaid";
  let busy = false;
  let said = "";
  let next: (() => void) | undefined;
  const runNext = () => {
    const work = next;
    next = undefined;
    work?.();
  };
  const moves: PageMoves = {
    afterAnswer: (work) => {
      next = work;
      if (!busy) {
        setTimeout(runNext, leaveMs);
      }
    },
    go: (target, words) => {
      tabMemory.write(showKey, words || undefined);
      if (isSheet() || format === "search") {
        tabMemory.write(saidKey, said || undefined);
      }
      location.assign(target);
    },
    uncover: () => {
      if (isSheet() || format === "search") {
        const words = said;
        close();
        showSaid(words);
      }
    },
  };
  const siteTools = createSiteTools((message) => bridge?.send(message), options.locale, pageActions(moves, options.locale));
  const address = () => location.pathname + location.search;
  const pageName = () => `${address()} ${document.title}`;
  let seenPage = pageName();
  const noteVisit = () => {
    if (visit.address !== address()) {
      visit = { address: address(), continued: tabMemory.read(openKey) !== undefined, resumes: 0 };
    }
  };
  const currentFields = (): ContextFields => {
    if (context?.address !== address()) {
      context = undefined;
    }
    return context?.fields ?? {};
  };
  const narrow = window.matchMedia(sheetQuery);
  const isSheet = () => narrow.matches;
  const isModal = () => shown && (isSheet() || format === "search");
  const tellVisibility = (focus = shown && !quiet) => bridge?.send({ kind: "visibility", open: shown, focus, title: document.title.slice(0, 200), sheet: isSheet() });
  const holdFocus = () => {
    if (root.classList.contains("ready")) {
      frameBox.querySelector("iframe")?.focus();
      return;
    }
    frameBox.focus({ preventScroll: true });
  };
  /*
   * On a small screen the panel of a block leaves the content of the page for
   * the top layer, where no style of the site can hold or cut the sheet.
   */
  const raiseLayer = () => {
    const raised = shown && format === "block" && isSheet() && typeof layer.showPopover === "function";
    if (raised === layer.hasAttribute("popover")) {
      return;
    }
    if (raised) {
      layer.setAttribute("popover", "manual");
      layer.showPopover();
      return;
    }
    layer.removeAttribute("popover");
  };
  const deliver = () => {
    if (connected && waiting) {
      bridge?.send(waiting);
      waiting = undefined;
    }
  };
  const paintState = () => {
    const names = [`is-${format}`, config.position === "bottomLeft" && "left", shown && "open", quiet && "quiet", tall && "tall", isSheet() && "sheet", `dock-${docked}`, root.classList.contains("ready") && "ready"];
    root.className = names.filter(Boolean).join(" ");
    frameBox.setAttribute("aria-modal", String(isModal()));
    raiseLayer();
    if (entry) {
      entry.main.setAttribute("aria-expanded", String(shown));
      let { name } = entry;
      if (shown) {
        name = texts.close;
      }
      entry.main.setAttribute("aria-label", name);
    }
  };
  const riseTo = (height: number) => {
    if (lifted !== Math.round(height)) {
      lifted = Math.round(height);
      host.style.setProperty("--lift", `${lifted}px`);
    }
  };
  const pinnedLift = (box: Pick<Box, "left" | "right">) => {
    if (format === "side") {
      return 0;
    }
    return bottomLift(box.left, box.right);
  };
  /*
   * Keeps the closed widget clear of what the site pins to the bottom and of
   * its buttons: it rises above a button in its way, and steps out of sight
   * where no place is free. An open panel only follows what the site pins.
   */
  const lift = () => {
    const main = entry?.elements.at(-1);
    if (!main || !host.isConnected || format === "block") {
      return;
    }
    if (isModal()) {
      return;
    }
    if (shown) {
      riseTo(pinnedLift(frameBox.getBoundingClientRect()));
      return;
    }
    main.getAnimations?.().forEach((move) => move.finish());
    const box = main.getBoundingClientRect();
    if (box.width === 0) {
      return;
    }
    const rest = { left: box.left, right: box.right, top: box.top + lifted, bottom: box.bottom + lifted };
    const first = pinnedLift(rest);
    const highest = Math.max(first, Math.min(window.innerHeight * maxLiftShare, rest.top));
    const free = freeLift(rest, first, actionsIn({ ...rest, top: rest.top - highest }), highest);
    riseTo(free ?? first);
    host.toggleAttribute("data-aside", free === undefined && shadow.activeElement === null);
    const teaser = entryBox.querySelector(".teaser:not([data-said])");
    teaser?.toggleAttribute("data-aside", coversAction(teaser.getBoundingClientRect()));
  };
  /** Opens the panel of the bar on the side where it covers fewer buttons of the site, the published one first. */
  const dock = () => {
    const sides = { left: { left: options.offsetX, right: options.offsetX + dockedWidth }, right: { left: window.innerWidth - options.offsetX - dockedWidth, right: window.innerWidth - options.offsetX } };
    const bottom = window.innerHeight - options.offsetY;
    const covered = (side: "left" | "right") => actionsIn({ ...sides[side], top: bottom - dockedHeight, bottom }).length;
    docked = "right";
    let other: "left" | "right" = "left";
    if (config.position === "bottomLeft") {
      docked = "left";
      other = "right";
    }
    if (format === "bar" && covered(other) < covered(docked)) {
      docked = other;
    }
  };

  const showBlock = () => {
    const unused = quiet && shadow.activeElement === null;
    if (shown && format === "block" && !isSheet() && !unused) {
      setTimeout(() => frameBox.scrollIntoView({ block: "nearest", behavior: "smooth" }), growMs);
    }
  };

  const unload = () => {
    siteTools.leave();
    bridge?.close();
    bridge = undefined;
    connected = false;
    root.classList.remove("ready");
    frameBox.replaceChildren();
  };
  const showFailure = () => {
    unload();
    frameBox.append(state);
    const actions = element("div", "actions");
    const retry = button("main", texts.retry);
    retry.onclick = () => load();
    const dismiss = button("", texts.close);
    dismiss.onclick = () => close();
    actions.append(retry, dismiss);
    state.setAttribute("role", "alert");
    state.replaceChildren(element("div", "", texts.failed), actions);
    if (shadow.activeElement === frameBox) {
      retry.focus({ preventScroll: true });
    }
  };
  const receive = (message: PanelMessage) => {
    if (message.kind === "close") {
      close();
      return;
    }
    if (message.kind === "size") {
      tall ||= message.tall;
      grow(message.height, message.tall);
      paintState();
      showBlock();
      return;
    }
    if (message.kind === "tool" || message.kind === "toolConfirm" || message.kind === "toolStop") {
      siteTools.receive(message);
      return;
    }
    if (message.kind === "busy") {
      ({ busy, said } = message);
      if (!busy) {
        setTimeout(runNext, leaveMs);
      }
      return;
    }
    if (message.kind === "stage") {
      selfTest?.report("service", message.ok, message.code);
      return;
    }
    if (message.kind === "readPage") {
      let page = null;
      if (message.withText) {
        page = readPage(message.selector);
      }
      bridge?.send({ kind: "page", requestID: message.requestID, page, fields: currentFields() });
      return;
    }
    root.classList.add("ready");
    host.style.setProperty("--radius", `${message.appearance.radius}px`);
    siteTools.announce();
    sendQuestions();
    if (shadow.activeElement === frameBox) {
      holdFocus();
    }
    tellVisibility();
    deliver();
  };
  /*
   * The frame only grows while it is open, so that the field and the buttons
   * stay under the finger. It opens at the height that it had the last time.
   */
  const setHeight = (height: number) => {
    frameHeight = Math.min(maxFrameHeight, Math.max(lowest, Math.ceil(height)));
    host.style.setProperty("--frame-height", `${frameHeight}px`);
  };
  const grow = (height: number, isConversation: boolean) => {
    if (!sized && !isConversation) {
      setHeight(height);
      tabMemory.write(heightKey, String(frameHeight));
    } else if (height > frameHeight) {
      setHeight(height);
    }
    sized = true;
  };
  const load = () => {
    unload();
    tall = quiet;
    sized = false;
    let first = homeHeight;
    if (format === "bar" || format === "block" || format === "search") {
      first = fieldHeight;
    }
    setHeight(Number(tabMemory.read(heightKey)) || first);
    state.removeAttribute("role");
    state.replaceChildren(texts.loading);
    const frame = document.createElement("iframe");
    frame.title = texts.panel;
    frame.referrerPolicy = "no-referrer";
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox");
    bridge = connectPanel(frame, panelOrigin, { ...options.overrides, format }, {
      onConnected: () => {
        connected = true;
        selfTest?.report("panel", true);
      },
      onMessage: receive,
      onFailure: (failure) => {
        selfTest?.report("panel", false, failure);
        showFailure();
      },
    });
    frame.src = `${panelOrigin}/${options.installationID}`;
    frameBox.append(state, frame);
  };

  const reveal = () => {
    shown = true;
    tabMemory.write(openKey, "1");
    if (format === "teaser") {
      hideTeaser.hide();
      entryBox.querySelector(".teaser")?.remove();
    }
    dock();
    frameBox.hidden = false;
    paintState();
    lift();
    if (!bridge) {
      load();
      return;
    }
    tellVisibility();
  };
  const open = () => {
    quiet = false;
    if (shown || options.unavailable) {
      return;
    }
    settle();
    quiet = false;
    reveal();
    holdFocus();
  };
  /*
   * Opens the panel again when the End User left it open on another page, and
   * leaves the focus and the scrolling to the site. Formats that cover the
   * page stay closed. A site that keeps removing the widget is not followed
   * for ever.
   */
  const resume = () => {
    if (tabMemory.read(openKey) === undefined || visit.resumes >= maxResumes || isSheet() || format === "search") {
      return;
    }
    visit.resumes += 1;
    quiet = true;
    tall = true;
    reveal();
  };
  const close = () => {
    if (!shown) {
      return;
    }
    shown = false;
    tabMemory.write(openKey, undefined);
    frameBox.hidden = true;
    paintState();
    tellVisibility();
    host.removeAttribute("data-aside");
    entry?.main.focus({ preventScroll: true });
    lift();
  };
  const toggle = () => {
    if (shown) {
      close();
      return;
    }
    open();
  };
  const send = (message: LoaderMessage) => {
    waiting = message;
    open();
    deliver();
  };

  const entryOptions = (drawn: FormatName) => ({ config: { ...config, questions: questions ?? config.questions }, format: drawn, texts, label: options.label, teaserHidden: hideTeaser.hidden() });
  /*
   * Says beside the closed widget what the Assistant just did on the page.
   * It leaves by itself, or as soon as the person goes on with the page, so
   * that it never stands in the way of a form.
   */
  const showSaid = (words: string) => {
    if (words === "" || !format) {
      return;
    }
    entryBox.querySelector(".teaser")?.remove();
    const card = teaserCard(entryOptions(format), { open, dismissTeaser: () => undefined }, words);
    card.dataset.said = "";
    card.style.animationDelay = "0s";
    entryBox.prepend(card);
    const watching = new AbortController();
    const { signal } = watching;
    const leave = () => {
      card.remove();
      watching.abort();
    };
    setTimeout(leave, saidMs);
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (!host.contains(event.target as Node)) {
          leave();
        }
      },
      { capture: true, signal },
    );
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape") {
          leave();
        }
      },
      { capture: true, signal },
    );
  };
  const drawEntry = () => {
    if (!format) {
      return;
    }
    entry = createEntry(entryOptions(format), { toggle, open, ask, dismissTeaser: hideTeaser.hide });
    entryBox.replaceChildren(...entry.elements);
    const lastWords = tabMemory.read(saidKey);
    if (lastWords) {
      tabMemory.write(saidKey, undefined);
    }
    if (lastWords && !isPrivatePage()) {
      showSaid(lastWords);
    }
    paintState();
  };
  /*
   * Only a question that a Member published is asked at once. One that the
   * page gave waits in the field, like every text of the site, so that no
   * script of the site can speak for the End User.
   */
  const ask = (question: number) => {
    const text = questions?.[question];
    if (text !== undefined) {
      send({ kind: "draft", text });
      return;
    }
    send({ kind: "ask", question });
  };
  const sendQuestions = () => bridge?.send({ kind: "questions", questions: questions ?? null });
  const readQuestions = () => {
    if (given?.address !== address()) {
      given = undefined;
    }
    const next = given?.questions ?? taggedQuestions(options.locale);
    if (JSON.stringify(next) === JSON.stringify(questions)) {
      return;
    }
    questions = next;
    sendQuestions();
    if (format === "bar" || format === "block") {
      drawEntry();
    }
  };
  const refresh = () => {
    readQuestions();
    if (seenPage !== pageName()) {
      seenPage = pageName();
      tellVisibility(false);
    }
  };
  /*
   * Puts the widget where its format belongs, again whenever the site changed
   * its page: a block follows its place and becomes the bubble without one.
   * An open panel stays where it is while it is still on the page.
   */
  const settle = () => {
    if (host.isConnected && shown) {
      return;
    }
    noteVisit();
    const spot = (config.format === "block" && blockSpot(config, visit.continued)) || undefined;
    let wanted: FormatName = config.format;
    if (wanted === "block" && !spot) {
      wanted = "bubble";
    }
    const moved = !host.isConnected || (spot !== undefined && !isAt(spot.element)) || (!spot && host.parentElement !== document.body);
    if (moved) {
      unload();
      shown = false;
      frameBox.hidden = true;
      if (spot) {
        spot.element.insertAdjacentElement(spot.place, host);
        host.removeAttribute("data-edge");
        host.toggleAttribute("data-in-page", true);
        host.toggleAttribute("data-edge", host.getBoundingClientRect().left < edgeRoom);
      } else {
        document.body.append(host);
      }
      paintState();
    }
    if (wanted !== format) {
      format = wanted;
      host.toggleAttribute("data-in-page", format === "block");
      unload();
      drawEntry();
    }
    lift();
    if (moved) {
      resume();
    }
  };
  const isAt = (place: Element) => host.parentElement === place || host.previousElementSibling === place || host.nextElementSibling === place;

  const start = () => {
    const shownHere = tabMemory.read(showKey);
    if (shownHere) {
      tabMemory.write(showKey, undefined);
      pointAt(shownHere);
    }
    host.style.setProperty("--teaser-delay", `${teaserDelayMs}ms`);
    readQuestions();
    settle();
  };
  const site: SiteWatch = {
    host,
    follow: config.format === "block",
    searchTarget: config.searchTarget,
    withSearch: () => format === "search",
    isOpen: () => shown,
    isPanelFocused: () => shadow.activeElement !== null,
    isModal,
    holdFocus,
    settle: () => settle(),
    refresh,
    lift,
    open,
    close: () => close(),
    resized: () => {
      paintState();
      tellVisibility(false);
    },
    narrow,
  };
  let stopWatching: () => void = () => undefined;
  backdrop.onclick = close;
  if (!options.unavailable) {
    start();
    stopWatching = watchSite(site);
  }
  if (location.hash === checkHash) {
    if (!host.isConnected) {
      document.body.append(host);
    }
    selfTest = createSelfTest(root, options.installationID);
    selfTest.report("script", true);
    if (options.unavailable) {
      selfTest.report("panel", false, "installationUnavailable");
    }
    open();
  }
  const destroy = () => {
    unload();
    stopWatching();
    host.remove();
    onDestroy();
  };
  return {
    open,
    close,
    toggle,
    destroy,
    remove: () => {
      tabMemory.write(openKey, undefined);
      destroy();
    },
    sendMessage: (text) => send({ kind: "draft", text: String(text).slice(0, maxDraftCharacters) }),
    registerTool: siteTools.register,
    setContext: (fields) => {
      context = { fields: boundedFields(fields), address: address() };
    },
    setQuestions: (list) => {
      given = { questions: questionsOf(list), address: address() };
      readQuestions();
    },
  };
}

