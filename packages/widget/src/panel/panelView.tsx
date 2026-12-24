import { useEffect, useLayoutEffect, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { maxDraftCharacters } from "../shared/messages.js";
import { HistoryView } from "./historyView.js";
import { HomeView } from "./homeView.js";
import { Glyph, Icon, Wordmark } from "./icons.js";
import { Messages } from "./messagesView.js";
import { firstViewOf } from "./panelModel.js";
import type { PanelActions, PanelModel } from "./panelModel.js";
import { NoticeView, OwnPageBar, PanelHeader } from "./panelParts.js";

const freshHeight = 400;
const roomAroundCard = 28;
const focusable = "a[href], button:not(:disabled), textarea:not(:disabled), input:not(:disabled), [tabindex='0']";

function Composer({ model, actions }: { model: PanelModel; actions: PanelActions }) {
  const { texts, draft, page } = model;
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (model.focusRequest > 0) {
      field.current?.focus();
    }
  }, [model.focusRequest]);
  useLayoutEffect(() => {
    const box = field.current;
    if (box) {
      box.style.height = "";
      if (draft !== "") {
        box.style.height = `${Math.min(box.scrollHeight, 132)}px`;
      }
    }
  }, [draft]);
  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      actions.send();
    }
  };
  const tooLong = draft.length > maxDraftCharacters;
  const waiting = model.requests.some((pending) => !pending.sending);
  const writing = model.isReplying && model.requests.length === 0;
  let hint = model.presentation.placeholder || texts.placeholder;
  if (waiting) {
    hint = texts.waitingForYou;
  }
  let pageLabel = texts.pageOff;
  if (page?.on) {
    pageLabel = texts.pageOn;
  }
  return (
    <div className="composer">
      {!waiting && model.isDraftGiven && draft !== "" && <p className="waiting">{texts.notSentYet}</p>}
      <div className="entry" data-held={model.requests.length > 0 || undefined}>
        <textarea ref={field} rows={1} aria-label={texts.placeholder} placeholder={hint} value={draft} onChange={(event) => actions.setDraft(event.target.value)} onKeyDown={onKeyDown} />
        {writing && (
          <button type="button" className="main" aria-label={texts.stop} title={texts.stop} onClick={actions.stop}>
            <Icon name="stop" size={22} />
          </button>
        )}
        {!writing && (
          <button type="button" className="main" aria-label={texts.send} title={texts.send} disabled={!model.sendable || tooLong} onClick={actions.send}>
            <Glyph name="send" size={17} />
          </button>
        )}
        {model.place === "search" && (
          <button type="button" className="icon paletteClose" aria-label={texts.close} title={texts.close} onClick={actions.close}>
            <Glyph name="close" />
          </button>
        )}
      </div>
      {tooLong && (
        <p className="problem" role="alert">
          {texts.tooLong}
        </p>
      )}
      <div className="attribution">
        {page && (
          <button type="button" className="page" aria-pressed={page.on} title={`${texts.pageHint} ${page.title}`} onClick={actions.togglePage}>
            <Icon name="page" size={13} />
            <span>{pageLabel}</span>
          </button>
        )}
        <Powered madeBy={model.madeBy} texts={texts} />
      </div>
    </div>
  );
}

/** Who runs the Assistant of this site, beside Wisp, when the Organization says it. */
function Powered({ madeBy, texts }: Pick<PanelModel, "madeBy" | "texts">) {
  if (!madeBy) {
    return (
      <span className="powered">
        {texts.poweredBy} <Wordmark />
      </span>
    );
  }
  return (
    <span className="powered">
      {texts.madeBy}
      {madeBy.address === "" && <span className="maker">{madeBy.name}</span>}
      {madeBy.address !== "" && (
        <a className="maker" href={madeBy.address} target="_blank" rel="noopener noreferrer">
          {madeBy.name}
        </a>
      )}
      {texts.madeWith} <Wordmark />
    </span>
  );
}

/*
 * The keys of an open panel, wherever the focus is in its frame: Escape
 * closes it, and Tab stays inside while the panel covers the page.
 */
function useKeys(panel: RefObject<HTMLElement | null>, modal: boolean, close: () => void): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        close();
        return;
      }
      if (event.key !== "Tab" || !modal) {
        return;
      }
      const reachable = [...(panel.current?.querySelectorAll<HTMLElement>(focusable) ?? [])].filter((element) => element.getClientRects().length > 0);
      let [from, to] = [reachable.at(-1), reachable[0]];
      if (event.shiftKey) {
        [from, to] = [to, from];
      }
      const { activeElement } = document;
      if (activeElement === from || !panel.current?.contains(activeElement)) {
        event.preventDefault();
        to?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [modal, close]);
}

/** Makes the frame taller while a card that does not fit waits for the End User. */
function useRoomForCard(panel: RefObject<HTMLElement | null>, waiting: boolean, resize: PanelActions["resize"]): void {
  const grown = useRef(false);
  useEffect(() => {
    const scroll = panel.current?.querySelector(".conversation .scroll");
    const card = scroll?.querySelector("[data-waiting]");
    let height = 0;
    if (panel.current && scroll && card) {
      height = card.getBoundingClientRect().height + roomAroundCard + panel.current.clientHeight - scroll.clientHeight;
    }
    if (waiting || grown.current) {
      grown.current = waiting;
      resize({ height, tall: true });
    }
  }, [waiting]);
}

export function PanelView({ model, actions }: { model: PanelModel; actions: PanelActions }) {
  const isFresh = model.view === "conversation" && firstViewOf(model.place) === "conversation" && model.messages.length === 0 && !model.isReplying && !model.isOpening;
  useEffect(() => {
    if (isFresh) {
      actions.resize({ height: freshHeight, tall: false });
      return;
    }
    if (model.view !== "home") {
      actions.resize({ height: 0, tall: true });
    }
  }, [model.view, isFresh]);
  const panel = useRef<HTMLElement>(null);
  useKeys(panel, model.isModal, actions.close);
  useRoomForCard(panel, model.requests.length > 0, actions.resize);
  return (
    <main ref={panel} className="panel" lang={model.locale} data-fresh={isFresh || undefined}>
      {model.place === "page" && <OwnPageBar model={model} />}
      {model.view !== "home" && <PanelHeader model={model} actions={actions} />}
      {model.storageWarning && <p className="warning">{model.texts.storageWarning}</p>}
      {model.view === "home" && <HomeView model={model} actions={actions} />}
      {model.view === "conversation" && <Messages model={model} actions={actions} />}
      {model.view === "history" && <HistoryView model={model} actions={actions} />}
      <NoticeView model={model} actions={actions} />
      {model.view !== "history" && <Composer model={model} actions={actions} />}
    </main>
  );
}
