import { useLayoutEffect, useRef } from "react";
import { coverOf } from "./appearance.js";
import { Avatar } from "./avatar.js";
import { Glyph, Icon } from "./icons.js";
import type { PanelActions, PanelModel } from "./panelModel.js";
import { HelpLink, Suggestions } from "./panelParts.js";
import { welcomeOf } from "./panelTexts.js";

export function HomeView({ model, actions }: { model: PanelModel; actions: PanelActions }) {
  const { texts, presentation, history } = model;
  const content = useRef<HTMLDivElement>(null);
  const cover = coverOf(presentation);
  const [latest] = history.items;
  useLayoutEffect(() => {
    const inner = content.current;
    const panel = inner?.closest("main");
    if (!inner || !panel) {
      return;
    }
    const measure = () => {
      const others = [...panel.children].filter((child) => !child.contains(inner));
      const height = others.reduce((sum, child) => sum + child.getBoundingClientRect().height, inner.scrollHeight);
      actions.resize({ height, tall: false });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    [...panel.children].forEach((child) => observer.observe(child));
    return () => observer.disconnect();
  }, [model.notice?.text, model.storageWarning]);
  let coverClass = "cover";
  if (!cover) {
    coverClass = "cover plain";
  }
  return (
    <div className="scroll home">
      <div ref={content}>
        <div className={coverClass}>
          {cover && <img src={cover} alt="" />}
          <div className="coverActions">
            {history.items.length > 0 && (
              <button type="button" className="round" aria-label={texts.history} title={texts.history} onClick={() => actions.show("history")}>
                <Icon name="history" size={17} />
              </button>
            )}
            <button type="button" className="round onlyInSite" aria-label={texts.close} title={texts.close} onClick={actions.close}>
              <Glyph name="close" size={17} />
            </button>
          </div>
          <div className="badge">
            <Avatar presentation={presentation} size={62} />
          </div>
        </div>
        <div className="intro">
          <h1>{presentation.displayName}</h1>
          <p className="welcome">{welcomeOf(presentation, texts)}</p>
          {latest && (
            <button type="button" className="resume" onClick={() => actions.open(latest.conversationID)}>
              <span>{texts.resume}</span>
              <strong>{latest.title ?? texts.untitled}</strong>
            </button>
          )}
          <Suggestions questions={model.questions} label={texts.examples} onPick={actions.ask} />
          <p className="note">
            {texts.disclosure} <HelpLink model={model} />
          </p>
        </div>
      </div>
    </div>
  );
}
