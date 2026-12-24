import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { presentationSchema } from "@usewisp/embed-protocol/installation";
import type { Presentation } from "@usewisp/embed-protocol/installation";
import { element } from "../loader/drawing.js";
import { createEntry } from "../loader/entry.js";
import { applyStyles, paintHost } from "../loader/styles.js";
import { loaderTexts } from "../loader/texts.js";
import { applyAppearance, coverOf, panelRadius } from "../panel/appearance.js";
import type { PanelActions } from "../panel/panelModel.js";
import { PanelView } from "../panel/panelView.js";
import { launcherConfigOf, sheetQuery } from "../shared/launcherConfig.js";
import { localeOf, textsIn } from "../shared/locale.js";
import { maxFrameHeight } from "../shared/messages.js";
import { fixtureModel, isPreviewState, samplePresentation } from "./fixtures.js";
import type { PreviewState } from "./fixtures.js";
import "../panel/fonts.css";
import "../panel/panel.css";
import "../panel/requestCard.css";
import "../panel/toolView.css";
import "./preview.css";

const nothing = () => undefined;
const narrow = window.matchMedia(sheetQuery);

interface Shown {
  presentation: Presentation;
  state: PreviewState | "closed";
}

function initialShown(): Shown {
  const asked = new URLSearchParams(location.search).get("state");
  if (isPreviewState(asked)) {
    return { presentation: samplePresentation, state: asked };
  }
  return { presentation: samplePresentation, state: "closed" };
}

function Site({ presentation, children }: { presentation: Presentation; children?: ReactNode }) {
  const cover = coverOf({ headerImage: "theme", theme: presentation.theme });
  return (
    <div className="site">
      <div className="siteBar" aria-hidden="true">
        <strong>{presentation.displayName}</strong>
        <i />
      </div>
      <div className="siteBody">
        <div className="siteLines">
          <b />
          <b />
          <s />
          <s />
          {children}
        </div>
        <img src={cover} alt="" />
      </div>
    </div>
  );
}

/*
 * The widget as the loader draws it on a site: the same closed elements and
 * the same styles in a shadow root, with the panel's components in the place
 * of the frame.
 */
function Widget({ shown, onState }: { shown: Shown; onState: (state: Shown["state"]) => void }) {
  const { presentation, state } = shown;
  const [host, setHost] = useState<HTMLElement | null>(null);
  const root = useRef<HTMLElement>(undefined);
  const [size, setSize] = useState<{ height: number; tall: boolean }>({ height: 408, tall: false });
  const { format } = presentation;
  const open = state !== "closed";
  const [slot] = useState(() => element("div", "previewWindow"));
  const sheet = narrow.matches;

  useLayoutEffect(() => {
    if (!host) {
      return;
    }
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    applyStyles(shadow);
    root.current = element("div");
    const locale = localeOf(presentation.locale);
    const config = launcherConfigOf({ ...presentation, ...textsIn(locale, presentation, presentation.translations) });
    paintHost(host, { ...config, offsetX: 28, offsetY: 28, height: 460 });
    host.style.setProperty("--radius", `${panelRadius[presentation.corners]}px`);
    host.toggleAttribute("data-in-page", format === "block");
    const toggle = () => {
      if (open) {
        onState("closed");
        return;
      }
      onState("welcome");
    };
    const entry = createEntry({ config, format, texts: loaderTexts(locale), label: "", teaserHidden: false }, { toggle, open: () => onState("welcome"), ask: () => onState("conversation"), dismissTeaser: nothing });
    const entryBox = element("div", "entry");
    entryBox.append(...entry.elements);
    const backdrop = element("div", "backdrop");
    backdrop.onclick = () => onState("closed");
    const frame = element("div", "frame");
    frame.hidden = !open;
    frame.append(document.createElement("slot"));
    root.current.append(entryBox, backdrop, frame);
    shadow.replaceChildren(root.current);
    host.append(slot);
  }, [host, presentation, open]);

  useLayoutEffect(() => {
    const names = [`is-${format}`, presentation.position === "bottomLeft" && "left", open && "open", size.tall && "tall", sheet && "sheet", "ready"];
    if (root.current) {
      root.current.className = names.filter(Boolean).join(" ");
    }
    host?.style.setProperty("--frame-height", `${Math.min(maxFrameHeight, Math.max(280, size.height))}px`);
  }, [host, presentation, open, size, sheet]);

  const actions = useMemo(
    (): PanelActions => ({
      close: () => onState("closed"),
      show: (view) => {
        if (view === "home") {
          onState("welcome");
        }
      },
      startNew: () => onState("welcome"),
      open: nothing,
      remove: async () => undefined,
      loadHistory: nothing,
      loadMore: nothing,
      setDraft: () => onState("conversation"),
      ask: () => onState("conversation"),
      press: () => onState("conversation"),
      send: nothing,
      stop: nothing,
      togglePage: nothing,
      reload: nothing,
      check: nothing,
      resize: setSize,
    }),
    [onState],
  );
  return (
    <>
      <wisp-widget ref={setHost} data-wisp-widget="" />
      {state !== "closed" && createPortal(<PanelView key={state} model={fixtureModel(presentation, state)} actions={actions} />, slot)}
    </>
  );
}

function controllers(): Window[] {
  const windows: Window[] = [];
  if (window.parent !== window) {
    windows.push(window.parent);
  }
  if (window.opener) {
    windows.push(window.opener as Window);
  }
  return windows;
}

/*
 * Shows the widget on a drawn site with fixed sample content. It opens no
 * connection to the service and reads no storage; the Console that frames or
 * opens it sends the look being edited.
 */
function Preview() {
  const [shown, setShown] = useState(initialShown);
  const { presentation } = shown;
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const data = event.data as { kind?: unknown; presentation?: unknown; state?: unknown } | null;
      if ((event.source !== window && !controllers().some((source) => source === event.source)) || data?.kind !== "wispPreview") {
        return;
      }
      const parsed = presentationSchema.safeParse(data.presentation);
      const { state } = data;
      if (parsed.success && (state === "closed" || isPreviewState(state))) {
        setShown({ presentation: parsed.data, state });
      }
    };
    window.addEventListener("message", receive);
    controllers().forEach((controller) => controller.postMessage({ kind: "wispPreviewReady" }, "*"));
    return () => window.removeEventListener("message", receive);
  }, []);
  useLayoutEffect(() => {
    applyAppearance(presentation);
    document.documentElement.dataset.place = presentation.format;
    document.documentElement.toggleAttribute("data-sheet", narrow.matches);
  }, [presentation]);
  const onState = useMemo(() => (state: Shown["state"]) => setShown((current) => ({ ...current, state })), []);
  const widget = <Widget key={presentation.format} shown={shown} onState={onState} />;
  if (presentation.format === "block") {
    return <Site presentation={presentation}>{widget}</Site>;
  }
  return (
    <>
      <Site presentation={presentation} />
      {widget}
    </>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(<Preview />);
