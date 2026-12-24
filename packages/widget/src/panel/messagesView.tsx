import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { Avatar } from "./avatar.js";
import { Glyph, Icon } from "./icons.js";
import { dayMarks, writtenTime } from "./messageTimes.js";
import type { ToolViewButton } from "../shared/toolView.js";
import type { PanelActions, PanelModel, ShownMessage } from "./panelModel.js";
import { Suggestions } from "./panelParts.js";
import { welcomeOf } from "./panelTexts.js";
import { numberToCall } from "./phoneNumbers.js";
import type { PhoneNumber } from "./phoneNumbers.js";
import { ReceiptView, RequestCardView } from "./requestCard.js";
import { answerOf, RichText } from "./richText.js";
import { ToolViewCard } from "./toolView.js";

const nearEnd = 48;
const roomAbove = 12;
const mostHidden = 26;
const glideFrom = 40;
const glideMs = 220;

function MessageView({ message, model, actions, newest = false }: { message: ShownMessage; model: PanelModel; actions?: PanelActions; newest?: boolean }) {
  const { texts, presentation, locale } = model;
  let time: string | undefined;
  if (message.at) {
    time = writtenTime(message.at, locale, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  }
  if (message.role === "receipt") {
    return (
      <li className="asks" title={time} data-newest={newest || undefined}>
        <ReceiptView receipt={message.receipt} texts={texts} />
      </li>
    );
  }
  if (message.role === "view") {
    const { kept, isLast } = message;
    const pressed = { isLast: isLast && !model.isReplying, pressing: model.pressing, onPress: (button: ToolViewButton, onItem: boolean) => actions?.press(kept, button, onItem) };
    return (
      <li className="asks" title={time} data-newest={newest || undefined}>
        <ToolViewCard view={kept.view} {...pressed} />
        {kept.after && <ToolViewCard view={kept.after} {...pressed} />}
      </li>
    );
  }
  if (message.role === "user") {
    return (
      <li className="user" title={time} data-newest={newest || undefined}>
        <span className="hidden">{texts.you}</span>
        <p>{message.text}</p>
      </li>
    );
  }
  return (
    <li className="assistant" title={time} data-newest={newest || undefined}>
      <span className="hidden">{texts.assistant}</span>
      <Avatar presentation={presentation} size={24} />
      <div className="bubble">
        <RichText text={message.text} site={model.siteOrigin} />
        {message.ending && <p className="ending">{texts[message.ending]}</p>}
      </div>
    </li>
  );
}

/** Whether the end is in sight, without the room that the row of the button to the end takes itself. */
function isNearEnd(scroll: HTMLElement, top = scroll.scrollTop): boolean {
  const row = scroll.parentElement?.querySelector<HTMLElement>(".toLatest")?.offsetHeight ?? 0;
  return scroll.scrollHeight - top - scroll.clientHeight - row < nearEnd;
}

/*
 * Keeps the newest thing in sight while it is written: at the end of the
 * Conversation while it fits, and at its own start once it is longer than
 * what is visible, so that it reads from its first line. A card that is a
 * little too tall loses its upper edge, so that its buttons are whole. It stops as soon as
 * the End User scrolls, and starts again with their next message or with a
 * card. Coming to the end follows the end.
 */
function useReading(box: RefObject<HTMLDivElement | null>, model: PanelModel) {
  const [atEnd, setAtEnd] = useState(true);
  const mode = useRef<"start" | "end" | "free">("start");
  const placedAt = useRef<number | undefined>(undefined);
  const gliding = useRef(0);
  /** Goes there at once for a line, and glides for more, so that the eye follows what moves. */
  const moveTo = (scroll: HTMLElement, wanted: number): number => {
    const from = scroll.scrollTop;
    const target = Math.max(0, Math.min(wanted, scroll.scrollHeight - scroll.clientHeight));
    cancelAnimationFrame(gliding.current);
    gliding.current = 0;
    if (placedAt.current === undefined || Math.abs(target - from) < glideFrom || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      scroll.scrollTop = target;
      return target;
    }
    const started = performance.now();
    const step = (now: number) => {
      const part = Math.min(1, Math.max(0, (now - started) / glideMs));
      scroll.scrollTop = from + (target - from) * (1 - (1 - part) ** 3);
      placedAt.current = scroll.scrollTop;
      gliding.current = 0;
      if (part < 1) {
        gliding.current = requestAnimationFrame(step);
      }
    };
    gliding.current = requestAnimationFrame(step);
    return target;
  };
  const place = () => {
    const scroll = box.current;
    if (!scroll) {
      return;
    }
    let target = scroll.scrollTop;
    if (mode.current === "end") {
      target = moveTo(scroll, scroll.scrollHeight);
    }
    const card = scroll.querySelector("[data-waiting]");
    const newest = card ?? scroll.querySelector("[data-newest]");
    if (mode.current === "start" && newest) {
      const box = newest.getBoundingClientRect();
      let above = roomAbove;
      if (card) {
        above -= Math.min(mostHidden, Math.max(0, box.height + 2 * roomAbove - scroll.clientHeight));
      }
      target = moveTo(scroll, scroll.scrollTop + box.top - scroll.getBoundingClientRect().top - above);
    }
    placedAt.current = scroll.scrollTop;
    setAtEnd(isNearEnd(scroll, target));
  };
  const asked = model.messages.findLast((message) => message.role === "user")?.key;
  useLayoutEffect(() => {
    mode.current = "start";
  }, [asked, model.requests.length]);
  useLayoutEffect(place);
  useEffect(() => {
    const scroll = box.current;
    if (!scroll) {
      return;
    }
    const observer = new ResizeObserver(() => {
      const { activeElement } = document;
      if (activeElement === scroll || !scroll.contains(activeElement)) {
        place();
      }
    });
    observer.observe(scroll);
    [...scroll.children].forEach((child) => observer.observe(child));
    return () => observer.disconnect();
  }, []);
  const onScroll = () => {
    const scroll = box.current;
    if (!scroll || gliding.current !== 0) {
      return;
    }
    const ended = isNearEnd(scroll);
    setAtEnd(ended);
    if (Math.abs(scroll.scrollTop - (placedAt.current ?? 0)) > 2) {
      placedAt.current = scroll.scrollTop;
      mode.current = "free";
      if (ended) {
        mode.current = "end";
      }
    }
  };
  const toEnd = () => {
    mode.current = "end";
    place();
  };
  return { atEnd, onScroll, toEnd };
}

function CallButton({ number, model }: { number: PhoneNumber; model: PanelModel }) {
  return (
    <a className="call" href={number.href} target="_blank" rel="noopener noreferrer">
      <Icon name="phone" size={18} />
      {model.texts.call.replace("{number}", number.text)}
    </a>
  );
}

function textsOf(messages: ShownMessage[], role: "user" | "assistant"): string[] {
  return messages.flatMap((message) => {
    if (message.role === role) {
      return [message.text];
    }
    return [];
  });
}

/** A link that is still being written shows its words only. */
function withoutHalfLink(reply: string): string {
  return reply.replace(/\[([^\]\n]*)(?:\](?:\([^)\s]*)?)?$/, "$1");
}

/** The number to call from everything the Assistant answered to the last message. */
function latestNumber(messages: ShownMessage[]): PhoneNumber | undefined {
  const asked = messages.findLastIndex((message) => message.role === "user");
  return numberToCall(textsOf(messages.slice(asked + 1), "assistant").map(answerOf).join("\n"), textsOf(messages, "user"));
}

export function Messages({ model, actions }: { model: PanelModel; actions: PanelActions }) {
  const { texts, messages, reply, isReplying, requests } = model;
  const scroll = useRef<HTMLDivElement>(null);
  const { atEnd, onScroll, toEnd } = useReading(scroll, model);
  const last = messages.at(-1);
  const waiting = requests.some((pending) => !pending.sending);
  const writing = isReplying && requests.length === 0;
  const days = dayMarks(messages.map((message) => message.at), Date.now(), model.locale);
  let number = latestNumber(messages);
  if (isReplying) {
    number ??= latestNumber(messages.slice(0, messages.findLastIndex((message) => message.role === "user")));
  }
  const question = textsOf(messages, "user").at(-1) ?? "";
  let announced = "";
  if (!isReplying && last?.role === "assistant") {
    announced = last.text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replaceAll("**", "");
  }
  if (waiting) {
    announced = texts.waitingForYou;
  }
  return (
    <div className="conversation">
      <div className="scroll" ref={scroll} onScroll={onScroll} tabIndex={0} role="group" aria-label={texts.assistant}>
        {model.isOpening && <p className="quiet">{texts.opening}</p>}
        <ul className="messages">
          <MessageView message={{ key: "welcome", role: "assistant", text: welcomeOf(model.presentation, texts) }} model={model} />
          {messages.map((message, index) => (
            <Fragment key={message.key}>
              {days[index] && <li className="mark">{days[index]}</li>}
              <MessageView message={message} model={model} actions={actions} newest={message === last && !writing} />
              {model.pageMarks[message.key] && <li className="mark">{texts.nowOn.replace("{page}", () => model.pageMarks[message.key] ?? "")}</li>}
            </Fragment>
          ))}
          {requests.map((pending, index) => (
            <li key={pending.requestID} className="asks" data-waiting={index === 0 || undefined}>
              <RequestCardView pending={pending} texts={texts} />
            </li>
          ))}
          {writing && (
            <li className="assistant" aria-hidden="true" data-newest>
              <Avatar presentation={model.presentation} size={24} />
              <div className="bubble">
                {reply && <RichText text={withoutHalfLink(reply)} site={model.siteOrigin} />}
                {!reply && <p className="thinking">{texts.thinking}</p>}
              </div>
            </li>
          )}
          {model.queued && (
            <li className="user" data-queued>
              <p>{model.queued}</p>
            </li>
          )}
          {model.isCut && !(last?.role === "assistant" && last.ending) && <li className="mark">{texts.interrupted}</li>}
        </ul>
        {number && <CallButton number={number} model={model} />}
        {messages.length === 0 && !isReplying && <Suggestions questions={model.questions} label={texts.examples} onPick={actions.ask} />}
        {model.isCut && <Suggestions questions={[texts.askAgain]} label={texts.interrupted} onPick={() => actions.ask(question)} />}
      </div>
      {!atEnd && (
        <div className="toLatest">
          <button type="button" className="latest" aria-label={texts.latest} title={texts.latest} onClick={toEnd}>
            <Glyph name="down" />
          </button>
        </div>
      )}
      <p className="hidden" role="status">
        {announced}
      </p>
    </div>
  );
}
