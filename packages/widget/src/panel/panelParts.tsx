import type { ReactNode } from "react";
import { Avatar } from "./avatar.js";
import { Glyph, Icon } from "./icons.js";
import type { PanelActions, PanelModel } from "./panelModel.js";

export function HelpLink({ model }: { model: PanelModel }) {
  const { helpURL } = model.presentation;
  if (!helpURL) {
    return null;
  }
  return (
    <a className="help" href={helpURL} target="_blank" rel="noopener noreferrer">
      {model.texts.human}
    </a>
  );
}

export function Suggestions({ questions, label, onPick }: { questions: string[]; label: string; onPick: (question: string) => void }) {
  if (questions.length === 0) {
    return null;
  }
  return (
    <ul className="suggestions" aria-label={label}>
      {questions.map((question) => (
        <li key={question}>
          <button type="button" onClick={() => onPick(question)}>
            {question}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function OwnPageBar({ model }: { model: PanelModel }) {
  return (
    <div className="ownBar">
      <strong>{model.presentation.displayName}</strong>
      <a href={model.siteOrigin} rel="noreferrer">
        {model.texts.backToSite}
      </a>
    </div>
  );
}

export function PanelHeader({ model, actions }: { model: PanelModel; actions: PanelActions }) {
  const { texts, view, presentation } = model;
  return (
    <header>
      <span className="handle" aria-hidden="true" />
      {view === "history" && (
        <button type="button" className="icon" aria-label={texts.back} onClick={() => actions.show("home")}>
          <Glyph name="back" />
        </button>
      )}
      {view === "conversation" && <Avatar presentation={presentation} size={38} onHeader />}
      <div className="identity">
        <h1>{presentation.displayName}</h1>
        <p>{texts.assistantLabel}</p>
      </div>
      {view === "conversation" && (
        <>
          <button type="button" className="icon" aria-label={texts.newConversation} title={texts.newConversation} onClick={actions.startNew}>
            <Icon name="plus" />
          </button>
          <button type="button" className="icon" aria-label={texts.history} title={texts.history} onClick={() => actions.show("history")}>
            <Icon name="history" />
          </button>
        </>
      )}
      <button type="button" className="icon onlyInSite" aria-label={texts.close} title={texts.close} onClick={actions.close}>
        <Glyph name="close" />
      </button>
    </header>
  );
}

export function NoticeView({ model, actions }: { model: PanelModel; actions: PanelActions }) {
  const { notice, texts } = model;
  if (!notice) {
    return null;
  }
  let action: ReactNode = <HelpLink model={model} />;
  if (notice.action === "reload" || notice.action === "check") {
    let retry = actions.check;
    if (notice.action === "reload") {
      retry = actions.reload;
    }
    action = (
      <div className="choices">
        <button type="button" onClick={retry}>
          {texts.retry}
        </button>
        <HelpLink model={model} />
      </div>
    );
  }
  return (
    <div className="notice" role="alert">
      <p>{notice.text}</p>
      {notice.action && action}
    </div>
  );
}
