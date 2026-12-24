import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, RefObject } from "react";
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";
import type { Message, ToolCard } from "@usewisp/embed-react/conversationStore";
import { useConversation } from "@usewisp/embed-react/useConversation";
import { useConversationClientTool } from "@usewisp/embed-react/useConversationClientTool";
import { isAnnouncement } from "@wisp-embed/widget/interim";
import { failureCodeOf, noticeOfCode, statusNotice } from "@wisp-embed/widget/notices";
import type { PanelNotice } from "@wisp-embed/widget/notices";
import { panelTexts } from "@wisp-embed/widget/panelTexts";
import { answerOf, RichText } from "@wisp-embed/widget/richText";
import { tabMemory } from "@wisp-embed/widget/tabMemory";
import type { Attention, Proposal } from "../contract.js";
import type { ToolLevel } from "../pack.js";
import { createConnectorAPI } from "./connectorAPI.js";
import type { ConnectorAPI, ConnectorConnection } from "./connectorAPI.js";
import { ProposalCard } from "./proposalCard.js";
import type { WaitingCard } from "./proposalCard.js";
import { tradeStaffPass } from "./staffSession.js";
import type { StaffService } from "./staffSession.js";
import { staffTexts } from "./staffTexts.js";
import type { StaffTexts } from "./staffTexts.js";
import { useReadingPlace } from "./useReadingPlace.js";

export interface StaffPanelProps {
  connection: ConnectorConnection;
  service: StaffService;
  name: string;
  welcome: string;
  questions: string[];
  tools: { name: string; level: ToolLevel }[];
  locale: "fr" | "en";
  asked?: { question: string; count: number };
  /** What the staff member has open, so that "this product" needs no name. */
  screen?: string | (() => string);
  /** The back office already shows what needs attention, so the panel does not repeat it. */
  quiet?: boolean;
  /** A change made elsewhere in the back office, which the Assistant should know of. */
  news?: { summary: string; count: number };
  onClose?: () => void;
  /** The person has just opened the panel, so the keyboard goes to its field. */
  takesFocus?: boolean;
  /** Checks what the Assistant asked for and gives what opens that screen. It throws, in words for the Assistant, when there is no such screen. */
  openScreen: (args: Record<string, unknown>) => () => void;
  /** The person has something on this page that opening another screen would lose. */
  hasEdits: () => boolean;
  onChanged: () => void;
  /** Runs after an applied change, once the Assistant knows of it, has finished its answer and nothing is half typed. */
  onSaved?: () => void;
}

const conversationKey = "wispStaffConversation";
const readingTime = 1200;
const replacedKey = (proposalID: string) => `wispStaffCard-${proposalID}`;

type CallWaiting = WaitingCard & { callID: string };

type NextScreen = RefObject<(() => void) | undefined>;

function StaffTool({ api, name, level, openScreen, hasEdits, nextScreen }: Pick<StaffPanelProps, "openScreen" | "hasEdits"> & { api: ConnectorAPI; name: string; level: ToolLevel; nextScreen: NextScreen }) {
  useConversationClientTool(name, async (args) => {
    if (level === "read") {
      return api.read(name, args);
    }
    if (level === "act") {
      if (hasEdits()) {
        throw new Error("Not opened: this page has changes that are not saved, and leaving would lose them. Tell the person to save them first.");
      }
      nextScreen.current = openScreen(args);
      return { state: "opensAfterYourAnswer" };
    }
    const proposal = await api.propose(name, args);
    return { state: "waitingForApproval", proposalID: proposal.proposalID, title: proposal.title, note: proposal.note };
  });
  return null;
}

function cardsOf(messages: readonly Message[]): number {
  return messages.flatMap((message) => {
    if (message.role === "tools") {
      return message.calls.filter((call) => proposalOf(call));
    }
    return [];
  }).length;
}

function proposalOf(call: ToolCard): string | undefined {
  if (call.outcome?.status !== "ok") {
    return undefined;
  }
  const result: unknown = call.outcome.result;
  if (typeof result === "object" && result !== null && "proposalID" in result && typeof result.proposalID === "string") {
    return result.proposalID;
  }
  return undefined;
}

/** The waiting cards of one answer that one press could approve: they do the same thing to different subjects. */
function alike(calls: readonly ToolCard[], waiting: readonly CallWaiting[]): CallWaiting[][] {
  const groups = new Map<string, CallWaiting[]>();
  for (const { callID } of calls) {
    const card = waiting.find((entry) => entry.callID === callID);
    if (card) {
      const key = `${card.tool} ${card.label}`;
      groups.set(key, [...(groups.get(key) ?? []), card]);
    }
  }
  return [...groups.values()].filter((cards) => cards.length > 1);
}

function StoredCard({ api, texts, proposalID, onDecided, revision, onWaiting, onRead }: { api: ConnectorAPI; texts: StaffTexts; proposalID: string; onDecided: (proposal: Proposal) => Promise<void>; revision: number; onWaiting: (waiting: WaitingCard | undefined) => void; onRead: () => void }) {
  const [proposal, setProposal] = useState<Proposal>();
  useEffect(() => {
    let live = true;
    void api.proposal(tabMemory.read(replacedKey(proposalID)) ?? proposalID).then(
      (read) => {
        if (live) {
          setProposal(read);
          onRead();
        }
      },
      () => onRead(),
    );
    return () => {
      live = false;
    };
  }, [api, proposalID]);
  return (proposal && <ProposalCard api={api} texts={texts} proposal={proposal} onDecided={onDecided} revision={revision} onWaiting={onWaiting} onReplaced={(next) => tabMemory.write(replacedKey(proposalID), next.proposalID)} />) || null;
}

function decisionText(proposal: Proposal): string {
  if (proposal.state === "applied") {
    return `Proposal ${proposal.proposalID}: applied. A staff member approved it, perhaps with other values. Saved: ${proposal.summary ?? proposal.title}.`;
  }
  if (proposal.summary?.startsWith("Undone: ")) {
    return `Proposal ${proposal.proposalID}: the staff member took it back. ${proposal.summary}. Read the data again before you talk about it.`;
  }
  return `Proposal ${proposal.proposalID}: ${proposal.state}. Nothing changed.`;
}

function Conversation(props: StaffPanelProps & { api: ConnectorAPI; texts: StaffTexts; nextScreen: NextScreen }) {
  const { api, texts, locale, asked, nextScreen } = props;
  const conversation = useConversation();
  const { messages, reply, isReplying, conversationID } = conversation;
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<PanelNotice>();
  const [attention, setAttention] = useState<Attention[]>();
  const [saved, setSaved] = useState(false);
  const [cardsBefore, setCardsBefore] = useState(Infinity);
  const [revision, setRevision] = useState(0);
  const [waiting, setWaiting] = useState<CallWaiting[]>([]);
  const [together, setTogether] = useState(false);
  const [cardsRead, setCardsRead] = useState(0);
  const askedHere = useRef(false);
  const noteWaiting = (callID: string, card: WaitingCard | undefined) =>
    setWaiting((cards) => {
      const others = cards.filter((entry) => entry.callID !== callID);
      if (card) {
        others.push({ ...card, callID });
      }
      return others;
    });
  /* One after the other: each card looks again if it still holds before it is approved. */
  const approveAll = async (cards: WaitingCard[]) => {
    setTogether(true);
    for (const card of cards) {
      await card.approve();
    }
    setTogether(false);
  };
  const latest = useRef(props);
  latest.current = props;
  const [resumedID] = useState(() => tabMemory.read(conversationKey));
  const resumed = useRef(false);
  const lastAsked = useRef(0);
  const toldScreen = useRef("");
  const scroll = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const panel = panelTexts(locale);

  const readAttention = useCallback(() => void api.attention().then(setAttention, () => setAttention([])), [api]);
  useEffect(readAttention, [readAttention]);
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState === "visible") {
        readAttention();
      }
    };
    document.addEventListener("visibilitychange", onReturn);
    return () => document.removeEventListener("visibilitychange", onReturn);
  }, [readAttention]);
  useEffect(() => {
    if (resumedID && !resumed.current) {
      resumed.current = true;
      conversation.startSession({ conversationID: resumedID });
      return;
    }
    tabMemory.write(conversationKey, conversationID);
  }, [conversationID]);
  useEffect(() => {
    if (conversation.status === "error" && conversation.message === "conversationNotFound") {
      conversation.endSession();
    }
  }, [conversation.status, conversation.message]);
  const { place, forgetPlace } = useReadingPlace(scroll, conversationID, messages.findLast((message) => message.role === "user")?.key);
  useLayoutEffect(place, [messages.length, reply, isReplying]);

  const notice = statusNotice(conversation, locale, panel) ?? failure;
  const busy = sending || isReplying;
  const tellScreen = async () => {
    let { screen } = props;
    if (typeof screen === "function") {
      screen = screen();
    }
    const told = `${conversation.getID()}\n${screen}`;
    if (!screen || toldScreen.current === told) {
      return;
    }
    await conversation.sendContextualUpdate(`Screen the staff member has open now. It replaces every screen given before.\n${screen}`);
    toldScreen.current = told;
  };
  const send = async (written: string) => {
    const question = written.trim();
    if (busy || question === "") {
      return;
    }
    nextScreen.current = undefined;
    forgetPlace();
    askedHere.current = true;
    setSending(true);
    setCardsBefore(cardsOf(messages));
    setFailure(undefined);
    setDraft("");
    if (!conversation.getID()) {
      conversation.startSession();
    }
    try {
      await api.attention();
      await tellScreen().catch(() => undefined);
      const outcome = await conversation.sendUserMessage(question);
      if (outcome.status === "failed" && !["cancelled", "aborted"].includes(outcome.reason)) {
        setFailure(noticeOfCode(outcome.code ?? outcome.reason, panel));
        setDraft(question);
      }
    } catch (error) {
      setFailure(noticeOfCode(failureCodeOf(error), panel));
      setDraft(question);
    } finally {
      setSending(false);
    }
  };
  useEffect(() => {
    if (asked && asked.count !== lastAsked.current) {
      lastAsked.current = asked.count;
      field.current?.focus();
      void send(asked.question);
    }
  }, [asked]);

  const { news } = props;
  useEffect(() => {
    if (!news) {
      return;
    }
    setRevision((count) => count + 1);
    readAttention();
    if (conversation.getID()) {
      void conversation.sendContextualUpdate(`A staff member changed this in the back office, outside this conversation: ${news.summary}. Read the data again before you talk about it.`).catch(() => undefined);
    }
  }, [news]);

  const decided = async (proposal: Proposal) => {
    setCardsBefore(Infinity);
    setRevision((count) => count + 1);
    props.onChanged();
    readAttention();
    try {
      await conversation.sendContextualUpdate(decisionText(proposal));
    } finally {
      if (proposal.state === "applied") {
        setSaved(true);
      }
    }
  };
  const settled = saved && !busy && draft === "" && waiting.length === 0;
  useEffect(() => {
    if (!settled) {
      return;
    }
    const timer = setTimeout(() => {
      setSaved(false);
      latest.current.onSaved?.();
    }, readingTime);
    return () => clearTimeout(timer);
  }, [settled]);
  useEffect(() => {
    if (props.takesFocus && window.matchMedia("(pointer: fine)").matches) {
      field.current?.focus();
    }
  }, []);
  const close = () => {
    props.onClose?.();
    if (saved) {
      props.onSaved?.();
    }
  };
  useEffect(() => {
    const open = nextScreen.current;
    if (busy || draft !== "" || !open) {
      return;
    }
    const timer = setTimeout(() => {
      nextScreen.current = undefined;
      if (latest.current.hasEdits()) {
        setFailure({ text: texts.notOpened, blocksSending: false });
        return;
      }
      open();
    }, readingTime);
    return () => clearTimeout(timer);
  }, [busy, draft]);
  const stop = () => {
    nextScreen.current = undefined;
    void conversation.stop();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send(draft);
    }
  };
  const fresh = messages.length === 0 && !busy;
  const cards = cardsOf(messages);
  let announced = "";
  if (cards > cardsBefore && !busy) {
    announced = texts.cardWaiting;
  }
  return (
    <div className="panel">
      <p className="announced" role="status" key={cards}>
        {announced}
      </p>
      <header>
        <h2>{props.name}</h2>
        {!fresh && (
          <button
            type="button"
            className="plain"
            onClick={() => {
              conversation.endSession({ cancelRunning: true });
              setFailure(undefined);
              readAttention();
              field.current?.focus();
            }}
          >
            {texts.newConversation}
          </button>
        )}
        {props.onClose && (
          <button type="button" className="close" aria-label={texts.close} title={texts.close} onClick={close}>
            ×
          </button>
        )}
      </header>
      <div className="scroll" ref={scroll} tabIndex={0} role="group" aria-label={props.name}>
        {fresh && (
          <div className="start">
            <p>{props.welcome}</p>
            {!props.quiet && attention && attention.length > 0 && (
              <>
                <h3>{texts.attention}</h3>
                <ul>
                  {attention.slice(0, 4).map((item) => (
                    <li key={item.key} data-tone={item.tone}>
                      <button type="button" onClick={() => void send(item.question)}>
                        <b>{item.title}</b>
                        <span>{item.detail}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {!props.quiet && attention?.length === 0 && <p>{texts.nothing}</p>}
          </div>
        )}
        <ol className="messages" data-loading={(!askedHere.current && cardsRead < cards) || undefined}>
          {messages.map((message) => {
            if (message.role === "tools") {
              return (
                <li key={message.key} className="tools">
                  {!isAnnouncement(answerOf(message.text)) && (
                    <div className="assistant">
                      <RichText text={message.text} site={location.origin} />
                    </div>
                  )}
                  {message.calls.map((call) => {
                    const proposalID = proposalOf(call);
                    if (proposalID) {
                      return <StoredCard key={call.callID} api={api} texts={texts} proposalID={proposalID} onDecided={decided} revision={revision} onWaiting={(card) => noteWaiting(call.callID, card)} onRead={() => setCardsRead((count) => count + 1)} />;
                    }
                    return null;
                  })}
                  {alike(message.calls, waiting).map((cards) => (
                    <button key={cards[0]?.callID} type="button" className="second" disabled={together} onClick={() => void approveAll(cards)}>
                      {texts.together.replace("{label}", cards[0]?.label ?? "").replace("{count}", String(cards.length))}
                    </button>
                  ))}
                </li>
              );
            }
            return (
              <li key={message.key} className={message.role}>
                {message.role === "user" && <p>{message.text}</p>}
                {message.role === "assistant" && <RichText text={message.text} site={location.origin} />}
              </li>
            );
          })}
          {busy && (
            <li className="assistant" aria-hidden="true">
              {(reply && <RichText text={reply} site={location.origin} />) || <p className="thinking">{texts.thinking}</p>}
            </li>
          )}
        </ol>
      </div>
      {notice && (
        <p className="problem" role="alert">
          {notice.text}
        </p>
      )}
      {fresh && (
        <div className="chips">
          {props.questions.map((question) => (
            <button key={question} type="button" onClick={() => void send(question)}>
              {question}
            </button>
          ))}
        </div>
      )}
      <div className="composer">
        <textarea ref={field} rows={1} value={draft} aria-label={texts.ask} placeholder={texts.ask} onChange={(event) => setDraft(event.target.value)} onKeyDown={onKeyDown} />
        {busy && (
          <button type="button" className="approve" onClick={stop}>
            {texts.stop}
          </button>
        )}
        {!busy && (
          <button type="button" className="approve" disabled={draft.trim() === ""} onClick={() => void send(draft)}>
            {texts.send}
          </button>
        )}
      </div>
    </div>
  );
}

/** The staff Assistant of one back office: it reads through the connector, and every change becomes a card that a person decides on. */
export function StaffPanel(props: StaffPanelProps) {
  const { service, connection } = props;
  const [api] = useState(() => createConnectorAPI(connection));
  const nextScreen: NextScreen = useRef(undefined);
  const texts = staffTexts(props.locale);
  return (
    <ConversationProvider serviceURL={service.serviceURL} assistantID={service.assistantID} verification={service.verification} getSessionToken={async () => tradeStaffPass(service, await api.session())}>
      {props.tools.map((tool) => (
        <StaffTool key={tool.name} api={api} name={tool.name} level={tool.level} openScreen={props.openScreen} hasEdits={props.hasEdits} nextScreen={nextScreen} />
      ))}
      <Conversation {...props} api={api} texts={texts} nextScreen={nextScreen} />
    </ConversationProvider>
  );
}
