import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons.js";
import { writtenTime } from "./messageTimes.js";
import { HelpLink } from "./panelParts.js";
import type { PanelActions, PanelModel, Summary } from "./panelModel.js";

function Entry({ summary, model, actions, onRemoved }: { summary: Summary; model: PanelModel; actions: PanelActions; onRemoved: () => void }) {
  const { texts, locale } = model;
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const title = summary.title ?? texts.untitled;
  if (asking) {
    return (
      <li className="asking">
        <p>{texts.confirmRemove}</p>
        <div>
          <button type="button" autoFocus disabled={busy} onClick={() => setAsking(false)}>
            {texts.cancel}
          </button>
          <button
            type="button"
            className="danger"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void actions
                .remove(summary.conversationID)
                .then(onRemoved)
                .catch(() => undefined)
                .finally(() => {
                  setBusy(false);
                  setAsking(false);
                });
            }}
          >
            {texts.remove}
          </button>
        </div>
      </li>
    );
  }
  return (
    <li>
      <button type="button" className="entryTitle" onClick={() => actions.open(summary.conversationID)}>
        <strong>{title}</strong>
        <span>{writtenTime(summary.lastMessageAt, locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
      </button>
      <button type="button" className="icon" aria-label={`${texts.remove} : ${title}`} onClick={() => setAsking(true)}>
        <Icon name="bin" />
      </button>
    </li>
  );
}

export function HistoryView({ model, actions }: { model: PanelModel; actions: PanelActions }) {
  const { texts, history } = model;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="scroll history">
      <h2 ref={heading} tabIndex={-1}>
        {texts.history}
      </h2>
      {history.problem && (
        <p className="problem" role="alert">
          {history.problem}
        </p>
      )}
      {history.failed && (
        <p className="problem" role="alert">
          {texts.historyFailed}{" "}
          <button type="button" className="text" onClick={actions.loadHistory}>
            {texts.retry}
          </button>
        </p>
      )}
      {!history.failed && !history.loaded && <p className="quiet">{texts.historyLoading}</p>}
      {history.loaded && history.items.length === 0 && <p className="quiet">{texts.historyEmpty}</p>}
      <ul>
        {history.items.map((summary) => (
          <Entry key={summary.conversationID} summary={summary} model={model} actions={actions} onRemoved={() => heading.current?.focus()} />
        ))}
      </ul>
      {history.more && (
        <button type="button" className="more" disabled={history.loading} onClick={actions.loadMore}>
          {texts.more}
        </button>
      )}
      <button type="button" className="more" onClick={actions.startNew}>
        {texts.newConversation}
      </button>
      <p className="note">
        {texts.historyNote} <HelpLink model={model} />
      </p>
    </div>
  );
}
