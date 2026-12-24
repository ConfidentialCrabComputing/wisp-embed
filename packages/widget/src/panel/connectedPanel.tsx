import { useEffect, useRef, useState } from "react";
import type { PublicInstallation } from "@usewisp/embed-protocol/installation";
import type { Message } from "@usewisp/embed-react/conversationStore";
import { useConversation } from "@usewisp/embed-react/useConversation";
import type { TurnOutcome } from "@usewisp/embed-sdk/turnStream";
import { isAnnouncement } from "../shared/interim.js";
import { maxSaid } from "../shared/messages.js";
import { tabMemory } from "../shared/tabMemory.js";
import { panelRadius } from "./appearance.js";
import { contactMemory } from "./contactMemory.js";
import type { HostBridge } from "./hostBridge.js";
import { failureCodeOf, isWaiting, noticeOfCode, statusNotice } from "./notices.js";
import type { PanelNotice } from "./notices.js";
import { pageUpdates } from "./pageContext.js";
import { firstViewOf } from "./panelModel.js";
import type { PanelActions, PanelModel, PanelPlace, ShownMessage } from "./panelModel.js";
import type { PanelLocale, PanelTexts } from "./panelTexts.js";
import { PanelView } from "./panelView.js";
import type { Receipt } from "./receipts.js";
import type { KeptView } from "./views.js";
import { answerOf } from "./richText.js";
import { SiteToolHandler, useSiteTools } from "./siteTools.js";
import { useHistory } from "./useHistory.js";

const endedByVisitor = new Set(["cancelled", "aborted", "turnCancelled"]);
const maxTimerMs = 2 ** 31 - 1;
const conversationKey = "wispConversation";
const pageKey = "wispPage";
const askedOnKey = "wispAskedOn";

/*
 * What the panel shows of a Conversation. What the Assistant wrote before it
 * used a tool stays, and a receipt stands where its card was. A receipt whose
 * call is not in the Conversation comes last.
 */
const fontWaitMs = 500;

/*
 * The Conversation as the panel draws it. What a tool showed and the receipt
 * of a card stand where the tool was called, and answers to press stand below
 * the question. Words that only announce a call, such as "let me check",
 * give their place to the answer as soon as it starts, unless a card stands
 * between them.
 */
export function shownMessages(messages: readonly Message[], receipts: readonly Receipt[], views: readonly KeptView[] = [], isWriting = false): ShownMessage[] {
  const waiting = new Map(receipts.map((receipt) => [receipt.callID, receipt]));
  const lastAsked = messages.findLastIndex((message) => message.role === "user");
  const viewOf = (callID: string, index: number, at?: string): ShownMessage[] => views.filter((kept) => kept.callID === callID).map((kept) => ({ key: `view:${callID}`, role: "view", kept, isLast: index > lastAsked, at }));
  const isAnswered = (index: number) => {
    const next = messages.slice(index + 1).find((message) => message.role !== "tools");
    return next?.role === "assistant" || (next === undefined && isWriting);
  };
  const receiptOf = (callID: string, at?: string): ShownMessage[] => {
    const receipt = waiting.get(callID);
    waiting.delete(callID);
    return (receipt && [{ key: `receipt:${callID}`, role: "receipt", receipt, at }]) || [];
  };
  const shownInOrder = messages.flatMap((message, index): ShownMessage[] => {
    if (message.role === "tools") {
      const kept = message.calls.flatMap((call) => [...receiptOf(call.callID, message.createdAt), ...viewOf(call.callID, index, message.createdAt)]);
      if (answerOf(message.text).trim() === "" || (isAnnouncement(answerOf(message.text)) && !kept.some((entry) => entry.role === "receipt") && isAnswered(index))) {
        return kept;
      }
      return [{ key: message.key, role: "assistant", text: message.text, at: message.createdAt }, ...kept];
    }
    const shown: ShownMessage = { key: message.key, role: message.role, text: message.text, at: message.createdAt };
    if (message.role === "assistant" && message.failure) {
      shown.ending = "interrupted";
      if (endedByVisitor.has(message.failure)) {
        shown.ending = "stopped";
      }
    }
    return [shown];
  });
  const isAgain = (entry: ShownMessage, index: number) => entry.role === "assistant" && repeats(saidBefore(shownInOrder.slice(0, index)), entry.text);
  const isChoice = (entry: ShownMessage) => entry.role === "view" && !entry.kept.view.title && entry.kept.view.items.length === 0;
  if (messages.length === 0) {
    return shownInOrder;
  }
  return [...shownInOrder.filter((entry, index) => !isChoice(entry) && !isAgain(entry, index)), ...shownInOrder.filter((entry) => isChoice(entry) && entry.role === "view" && entry.isLast), ...[...waiting.keys()].flatMap((callID) => receiptOf(callID))];
}

const plainWords = (text: string) => text.replace(/[*_]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

/** Whether the Assistant says again the end of what it just wrote, as it does with a question whose answers it shows. */
export function repeats(before: string, text: string): boolean {
  const again = plainWords(text);
  return again !== "" && plainWords(before).includes(again);
}

/** What the Assistant already wrote since the last message of the End User. */
function saidBefore(messages: readonly ShownMessage[]): string {
  return messages
    .slice(messages.findLastIndex((entry) => entry.role === "user") + 1)
    .flatMap((entry) => (entry.role === "assistant" && [entry.text]) || [])
    .join("\n");
}

function failureCode(outcome: TurnOutcome): string | undefined {
  if (outcome.status !== "failed" || endedByVisitor.has(outcome.reason) || endedByVisitor.has(outcome.code ?? "")) {
    return undefined;
  }
  return outcome.code ?? outcome.reason;
}

/** The first whole sentences that fit beside the closed widget. */
function shortened(said: string): string {
  let kept = "";
  for (const sentence of said.match(/.+?[.!?…](?=\s|$)\s*|.+$/g) ?? []) {
    if ((kept + sentence).trim().length > maxSaid) {
      break;
    }
    kept += sentence;
  }
  return kept.trim() || `${said.slice(0, maxSaid - 1)}…`;
}

/** Waits a moment for the letters of the panel, so that its text does not move once it shows. */
async function fontReady(): Promise<void> {
  const { fontFamily } = getComputedStyle(document.body);
  await Promise.race([Promise.all([400, 600].map((weight) => document.fonts?.load(`${weight} 16px ${fontFamily}`))), new Promise((resolve) => setTimeout(resolve, fontWaitMs))]).catch(() => undefined);
}

export interface ConnectedPanelProps {
  installation: PublicInstallation;
  bridge: HostBridge;
  place: PanelPlace;
  locale: PanelLocale;
  texts: PanelTexts;
  storageWarning: boolean;
}

export function ConnectedPanel({ installation, bridge, place, locale, texts, storageWarning }: ConnectedPanelProps) {
  const { presentation } = installation;
  const conversation = useConversation();
  const firstView = firstViewOf(place);
  const [resumedID] = useState(() => tabMemory.read(conversationKey));
  const [view, setView] = useState<PanelModel["view"]>(() => (resumedID && "conversation") || firstView);
  const [draft, setDraft] = useState("");
  const [isDraftGiven, setIsDraftGiven] = useState(false);
  const [failure, setFailure] = useState<PanelNotice>();
  const [pageOn, setPageOn] = useState(() => presentation.readPage && tabMemory.read(pageKey) !== "off");
  const [title, setTitle] = useState("");
  const [sheet, setSheet] = useState(false);
  const [pageQuestions, setPageQuestions] = useState<string[] | null>(null);
  const [askedOn, setAskedOn] = useState(() => tabMemory.read(askedOnKey));
  const [pageMarks, setPageMarks] = useState<Record<string, string>>({});
  const [contact] = useState(() => contactMemory(installation.installationID));
  const [focusRequest, setFocusRequest] = useState(0);
  const [sending, setSending] = useState(false);
  const [asked, setAsked] = useState<{ question: string }>();
  const [, setClock] = useState(0);
  const describedPage = useRef("");
  const resumed = useRef(false);
  const { status, retryAt, isReplying, messages, conversationID } = conversation;

  const history = useHistory(conversation.listConversations, (error) => {
    bridge.send({ kind: "stage", ok: false, code: failureCodeOf(error).slice(0, 60) });
    const notice = noticeOfCode(failureCodeOf(error), texts);
    if (notice.blocksSending) {
      setFailure(notice);
    }
  });

  useEffect(() => {
    void history.load().then((ok) => {
      if (ok) {
        bridge.send({ kind: "stage", ok: true, code: "" });
      }
    });
    void fontReady().then(() => bridge.send({ kind: "ready", appearance: { color: presentation.accent, position: presentation.position, radius: panelRadius[presentation.corners] } }));
    return bridge.subscribe((message) => {
      if (message.kind === "visibility") {
        setTitle(message.title);
        setSheet(message.sheet);
        document.documentElement.toggleAttribute("data-sheet", message.sheet);
        if (message.focus) {
          setFocusRequest((count) => count + 1);
        }
      }
      if (message.kind === "questions") {
        setPageQuestions(message.questions);
      }
      if (message.kind === "ask") {
        const question = presentation.starterQuestions[message.question];
        if (question) {
          setAsked({ question });
        }
      }
      if (message.kind === "draft") {
        setDraft(message.text);
        setIsDraftGiven(true);
        setView((shown) => {
          if (shown === "history") {
            return firstView;
          }
          return shown;
        });
        setFocusRequest((count) => count + 1);
      }
    });
  }, []);

  const siteTools = useSiteTools(bridge, contact, { conversationID, messages });
  const questions = pageQuestions ?? presentation.starterQuestions;
  const shown = shownMessages(
    messages,
    siteTools.receipts.filter((receipt) => receipt.conversationID === conversationID),
    siteTools.views.filter((kept) => kept.conversationID === conversationID),
    answerOf(conversation.reply).trim() !== "",
  );
  const lastKey = shown.at(-1)?.key;
  const readsPage = presentation.readPage && place !== "page";
  const movedTo = readsPage && pageOn && title !== "" && askedOn !== undefined && askedOn !== title && title;
  const noteAskedOn = (page: string | undefined) => {
    setAskedOn(page);
    tabMemory.write(askedOnKey, page);
  };

  useEffect(() => {
    if (resumedID && !resumed.current) {
      resumed.current = true;
      conversation.startSession({ conversationID: resumedID });
      return;
    }
    tabMemory.write(conversationKey, conversationID);
  }, [conversationID]);

  useEffect(() => {
    if (!isWaiting(retryAt)) {
      return;
    }
    const timer = setTimeout(() => setClock(Date.now()), Math.min(Date.parse(retryAt ?? "") - Date.now() + 250, maxTimerMs));
    return () => clearTimeout(timer);
  }, [retryAt]);

  useEffect(() => {
    if (view === "conversation" && status === "error" && conversation.message === "conversationNotFound") {
      conversation.endSession();
      if (conversationID === resumedID && messages.length === 0) {
        setView(firstView);
        return;
      }
      history.setProblem(texts.gone);
      setView("history");
      void history.load();
    }
  }, [view, status, conversation.message]);

  const describePage = async (activeID: string) => {
    const answer = await bridge.readPage(presentation.pageSelector, presentation.readPage && pageOn);
    const updates = pageUpdates(answer.page, answer.fields, describedPage.current.startsWith(activeID) || messages.length > 0);
    const described = `${activeID}\n${updates.join("\n")}`;
    if (updates.length === 0 || describedPage.current === described) {
      return;
    }
    for (const update of updates) {
      await conversation.sendContextualUpdate(update);
    }
    describedPage.current = described;
  };

  const notice = statusNotice(conversation, locale, texts) ?? failure;
  const isOpening = status === "connecting" || (resumedID !== undefined && !resumed.current);
  const canSend = !sending && !isReplying && notice?.blocksSending !== true;
  const ready = canSend && !isOpening;
  const sendable = (canSend || isOpening) && draft.trim() !== "";

  const send = async (written: string) => {
    const text = written.trim();
    if (!ready || text === "") {
      return;
    }
    setSending(true);
    setDraft("");
    setFailure(undefined);
    history.setProblem(undefined);
    let activeID = conversation.getID();
    if (view !== "conversation" || !activeID) {
      activeID = conversation.startSession();
    }
    setView("conversation");
    if (movedTo && lastKey) {
      setPageMarks((marks) => ({ ...marks, [lastKey]: movedTo }));
    }
    noteAskedOn(title);
    const keepDraft = () => setDraft((typed) => typed || text);
    try {
      await describePage(activeID).catch(() => undefined);
      setSending(false);
      const outcome = await conversation.sendUserMessage(text);
      const code = failureCode(outcome);
      if (code !== undefined) {
        setFailure(noticeOfCode(code, texts));
      }
      if (code !== undefined || outcome.status === "limit") {
        keepDraft();
      }
    } catch (error) {
      setFailure(noticeOfCode(failureCodeOf(error), texts));
      keepDraft();
    } finally {
      setSending(false);
      void history.load();
    }
  };

  const isBusy = isReplying || sending;
  const lastSaid = shown.findLast((message) => message.role === "assistant");
  useEffect(() => {
    let said = "";
    if (!isBusy && lastSaid?.role === "assistant") {
      said = answerOf(lastSaid.text).replaceAll(/\[([^\]]*)\]\([^)]*\)|[*_`#]/g, "$1").replaceAll(/\s+/g, " ").trim();
    }
    if (said.length > maxSaid) {
      said = shortened(said);
    }
    bridge.send({ kind: "busy", busy: isBusy, said });
  }, [isBusy]);
  useEffect(() => {
    if (asked && ready) {
      setAsked(undefined);
      void send(asked.question);
    }
  }, [asked, ready]);

  const lastMessage = messages.at(-1);
  const isUnanswered = lastMessage?.role === "user" || lastMessage?.role === "tools" || (lastMessage?.role === "assistant" && lastMessage.failure !== undefined && !endedByVisitor.has(lastMessage.failure));

  const actions: PanelActions = {
    close: () => bridge.send({ kind: "close" }),
    show: (next) => {
      history.setProblem(undefined);
      if (next === "history") {
        void history.load();
      }
      if (next === "home") {
        setView(firstView);
        return;
      }
      setView(next);
    },
    startNew: () => {
      conversation.endSession({ cancelRunning: true });
      noteAskedOn(undefined);
      setFailure(undefined);
      setView(firstView);
      setFocusRequest((count) => count + 1);
    },
    open: (selectedID) => {
      history.setProblem(undefined);
      setFailure(undefined);
      if (selectedID !== conversationID) {
        conversation.startSession({ conversationID: selectedID, cancelRunning: true });
        noteAskedOn(undefined);
      }
      setView("conversation");
      setFocusRequest((count) => count + 1);
    },
    remove: async (selectedID) => {
      history.setProblem(undefined);
      try {
        await conversation.deleteConversation(selectedID);
      } catch (error) {
        history.setProblem(texts.removeFailed);
        throw error;
      }
      siteTools.forget(selectedID);
      await history.load();
    },
    loadHistory: () => void history.load(),
    loadMore: () => void history.loadMore(),
    setDraft: (text) => {
      setDraft(text);
      setIsDraftGiven(false);
    },
    ask: (question) => setAsked({ question }),
    press: (kept, button, onItem) => {
      if (button.say !== undefined) {
        setAsked({ question: button.say });
        if (window.matchMedia("(pointer: fine)").matches) {
          setFocusRequest((count) => count + 1);
        }
        return;
      }
      void siteTools
        .press(kept, button, onItem)
        .then((result) => conversation.sendContextualUpdate(`The person pressed “${button.label}” in what you showed them. It was done: ${JSON.stringify(result).slice(0, 1500)}`))
        .catch(() => undefined);
    },
    send: () => {
      const card = siteTools.pending.find((entry) => !entry.sending);
      if (card && draft.trim() !== "") {
        card.decline();
        setAsked({ question: draft });
        setDraft("");
        return;
      }
      if ((isOpening || isBusy) && asked === undefined && notice?.blocksSending !== true && draft.trim() !== "") {
        setAsked({ question: draft });
        setDraft("");
        return;
      }
      void send(draft);
    },
    stop: () => void conversation.stop(),
    togglePage: () => {
      setPageOn(!pageOn);
      if (pageOn) {
        tabMemory.write(pageKey, "off");
        return;
      }
      tabMemory.write(pageKey, undefined);
    },
    reload: () => location.reload(),
    resize: (size) => bridge.send({ kind: "size", ...size }),
    check: () => {
      setFailure(undefined);
      void history.load();
    },
  };

  let page: PanelModel["page"];
  if (readsPage) {
    page = { title, on: pageOn };
  }
  let marks = pageMarks;
  if (movedTo && lastKey) {
    marks = { ...pageMarks, [lastKey]: movedTo };
  }
  let { reply } = conversation;
  if (repeats(saidBefore(shown), reply)) {
    reply = "";
  }
  const model: PanelModel = {
    place,
    siteOrigin: installation.siteOrigin,
    presentation,
    madeBy: installation.madeBy,
    locale,
    texts,
    view,
    questions,
    messages: shown,
    pageMarks: marks,
    reply,
    queued: (isBusy && asked?.question) || "",
    isReplying: isReplying || sending,
    requests: siteTools.pending,
    pressing: siteTools.pressing,
    isModal: place !== "page" && (sheet || place === "search"),
    isOpening,
    isCut: isUnanswered && !isBusy && !isOpening && !notice,
    draft,
    sendable: sendable || (draft.trim() !== "" && siteTools.pending.some((entry) => !entry.sending)),
    isDraftGiven,
    history: history.model,
    notice,
    storageWarning,
    page,
    focusRequest,
  };
  return (
    <>
      {siteTools.names.map((name) => (
        <SiteToolHandler key={name} name={name} call={siteTools.call} />
      ))}
      <PanelView model={model} actions={actions} />
    </>
  );
}
