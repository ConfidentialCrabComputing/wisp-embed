import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type {
  Message,
  ToolsMessage,
} from "@usewisp/embed-react/conversationStore";
import { useConversation } from "@usewisp/embed-react/useConversation";
import { useDictation } from "@usewisp/embed-react/useDictation";
import type { Route } from "./consoleRoutes.js";
import { CopilotDictationButton, withDictated } from "./copilotDictation.js";
import { ProposalCard, useProposalDecision } from "./copilotProposalCard.js";
import type { Decide, ProposalDecisions } from "./copilotProposalCard.js";
import type { Proposal } from "./copilotProposals.js";
import { CopilotRichText } from "./copilotRichText.js";
import { pageSuggestions } from "./copilotSuggestions.js";
import { suggestFollowUpsTool } from "./copilotTools.js";
import arrowIcon from "./icons/arrowRight.svg";
import closeIcon from "./icons/close.svg";

export type PanelSide = "narrow" | "wide";

interface CopilotPanelProps extends ProposalDecisions {
  route: Route;
  onClose: () => void;
  proposals: Proposal[];
  leaving?: PanelSide;
  hidden?: boolean;
}

interface FollowUps {
  callID: string;
  suggestions: string[];
}

function shownCalls(message: ToolsMessage) {
  return message.calls.filter((call) => call.name !== suggestFollowUpsTool);
}

function toolLine(message: ToolsMessage): string {
  const names = shownCalls(message)
    .map((call) => call.name)
    .join(", ");
  if (message.outstanding) {
    return `Running ${names}…`;
  }
  return `Ran ${names}`;
}

const failureLabels: Record<string, string> = {
  modelUnavailable:
    "The model is unavailable right now. Try again in a moment.",
  modelMismatch: "The model changed during the answer. Try again.",
  modelFailed: "The model failed to answer. Try again.",
  turnExpired: "The answer took too long. Try again.",
  contextTooLong:
    "This Conversation is too long. Select New conversation to start another one.",
  knowledgeBaseUnavailable:
    "The Knowledge Base is unavailable right now. Try again in a moment.",
  conversationDeleted:
    "This Conversation was deleted. Select New conversation to start another one.",
  interrupted: "This answer was interrupted.",
  cancelled: "This answer was stopped.",
};

export function failureLabel(reason: string): string {
  return failureLabels[reason] ?? `This answer failed (${reason}).`;
}

const timeMarker = String.raw`\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\]`;
const leadingMarker = new RegExp(String.raw`^${timeMarker} (?=\S)`);
const echoedMarker = new RegExp(
  String.raw`(^|\n)[ \t]*${timeMarker}[ \t]*(\n[\s\S]*)?$`,
);

/*
 * The service puts a time marker before each message and tool result that the
 * model reads, and the model sometimes copies one. A marker before the answer
 * goes. A marker alone on its line starts a copied tool result, so it goes
 * with all the text after it.
 */
function modelText(text: string): string {
  return text.replace(leadingMarker, "").replace(echoedMarker, "");
}

function ModelText({ text }: { text: string }) {
  const shown = modelText(text);
  if (!shown.trim()) {
    return null;
  }
  return (
    <div className="copilot-message">
      <CopilotRichText text={shown} />
    </div>
  );
}

function proposalIDOf(outcome: ToolsMessage["calls"][number]["outcome"]) {
  if (outcome?.status !== "ok") {
    return undefined;
  }
  const { result } = outcome;
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    return undefined;
  }
  return result.proposalID;
}

function proposalsOf(message: ToolsMessage, proposals: Proposal[]) {
  const proposalIDs = message.calls.map((call) => proposalIDOf(call.outcome));
  return proposals.filter((proposal) =>
    proposalIDs.includes(proposal.proposalID),
  );
}

/*
 * The model answers, then calls suggestFollowUps, then gets one more round.
 * Text from that round repeats or pads the answer, so it stays hidden when the
 * Turn already had text before the call.
 */
function repeatedText(messages: readonly Message[]) {
  const hidden = new Set<string>();
  let answered = false;
  let suggested = false;
  for (const message of messages) {
    if (message.role === "user") {
      answered = false;
      suggested = false;
      continue;
    }
    if (answered && suggested) {
      hidden.add(message.key);
    }
    if (modelText(message.text).trim()) {
      answered = true;
    }
    if (
      message.role === "tools" &&
      message.calls.some((call) => call.name === suggestFollowUpsTool)
    ) {
      suggested = true;
    }
  }
  return { hidden, replyHidden: answered && suggested };
}

function MessageRow({
  message,
  proposals,
  decide,
  textHidden,
}: {
  message: Message;
  proposals: Proposal[];
  decide: Decide;
  textHidden: boolean;
}) {
  let text = message.text;
  if (textHidden) {
    text = "";
  }
  if (message.role === "user") {
    return (
      <p className="copilot-message copilot-message-user">{message.text}</p>
    );
  }
  if (message.role === "tools") {
    return (
      <>
        <ModelText text={text} />
        {shownCalls(message).length > 0 && (
          <p className="copilot-tools">{toolLine(message)}</p>
        )}
        {proposalsOf(message, proposals).map((proposal) => (
          <ProposalCard
            key={proposal.proposalID}
            proposal={proposal}
            decide={decide}
          />
        ))}
      </>
    );
  }
  return (
    <>
      <ModelText text={text} />
      {message.failure && (
        <p className="copilot-failure" role="alert">
          {failureLabel(message.failure)}
        </p>
      )}
    </>
  );
}

function followUpsOf(messages: readonly Message[]): FollowUps | undefined {
  const asked = messages.findLastIndex((message) => message.role === "user");
  for (const message of messages.slice(asked + 1).reverse()) {
    if (message.role !== "tools") {
      continue;
    }
    const call = message.calls.findLast(
      (candidate) =>
        candidate.name === suggestFollowUpsTool &&
        candidate.outcome?.status === "ok",
    );
    const listed = call?.arguments.suggestions;
    if (call && Array.isArray(listed)) {
      return {
        callID: call.callID,
        suggestions: listed.filter((entry) => typeof entry === "string"),
      };
    }
  }
  return undefined;
}

function lastAnswer(
  messages: readonly Message[],
  hidden: ReadonlySet<string>,
): string {
  const asked = messages.findLastIndex((message) => message.role === "user");
  const answers = messages
    .slice(asked + 1)
    .filter(
      (message) =>
        message.role !== "user" &&
        modelText(message.text).trim() &&
        !hidden.has(message.key),
    );
  const text = modelText(answers.at(-1)?.text ?? "");
  if (!text) {
    return "";
  }
  return `The Copilot answered: ${text.replace(/\*\*|`/g, "")}`;
}

interface SuggestionsProps {
  suggestions: string[];
  onPick: (text: string) => void;
}

function Welcome({
  route,
  onPick,
}: {
  route: Route;
  onPick: SuggestionsProps["onPick"];
}) {
  const { intro, suggestions } = pageSuggestions(route);
  return (
    <div className="copilot-welcome">
      <p>{intro}</p>
      <p className="helper-text">You accept each change before it is saved.</p>
      <Suggestions suggestions={suggestions} onPick={onPick} />
    </div>
  );
}

function Suggestions({ suggestions, onPick }: SuggestionsProps) {
  return (
    <div className="copilot-suggestions">
      <h3 id="copilot-suggestions">Suggestions</h3>
      <ul aria-labelledby="copilot-suggestions">
        {suggestions.map((suggestion) => (
          <li key={suggestion}>
            <button type="button" onClick={() => onPick(suggestion)}>
              {suggestion}
              <img src={arrowIcon} alt="" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function CopilotPanel({
  route,
  onClose,
  proposals,
  leaving,
  hidden,
  ...decisions
}: CopilotPanelProps) {
  const decide = useProposalDecision(decisions);
  const {
    status,
    messages,
    reply,
    isReplying,
    conversationID,
    capabilities,
    startSession,
    endSession,
    sendUserMessage,
  } = useConversation();
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string>();
  const dictating = useDictation().status !== "idle";
  const dictationBase = useRef("");
  const showDictated = useCallback((text: string) => setDraft(withDictated(dictationBase.current, text)), []);
  const dictationRefused = useCallback(() => setProblem("The dictation could not start. Type the message instead."), []);
  const end = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const composerProbe = useRef<HTMLTextAreaElement>(null);
  const saving = proposals.some((proposal) => proposal.state === "applying");
  const followUps = followUpsOf(messages);
  const repeated = repeatedText(messages);
  const [followUpsPage, setFollowUpsPage] = useState<{
    callID: string;
    view: Route["view"];
  }>();
  if (followUps && followUps.callID !== followUpsPage?.callID) {
    setFollowUpsPage({ callID: followUps.callID, view: route.view });
  }

  useEffect(() => {
    if (leaving === undefined && !hidden) {
      composer.current?.focus();
    }
  }, [leaving, hidden]);

  useLayoutEffect(() => {
    const field = composer.current;
    const probe = composerProbe.current;
    if (!field || !probe) {
      return;
    }
    probe.value = draft;
    field.style.height = `${probe.scrollHeight}px`;
    if (dictating) {
      field.scrollTop = field.scrollHeight;
    }
  }, [draft, dictating]);

  useEffect(() => {
    if (!conversationID) {
      startSession();
    }
  }, [conversationID, startSession]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, reply]);

  function offered(): string[] {
    const asked = messages.findLast((message) => message.role === "user");
    let suggestions = pageSuggestions(route).suggestions;
    if (followUps && followUpsPage?.view === route.view) {
      suggestions = followUps.suggestions;
    }
    return suggestions.filter((suggestion) => suggestion !== asked?.text);
  }

  function startOver(): void {
    setDraft("");
    setProblem(undefined);
    endSession();
  }

  function dictationStarts(): void {
    dictationBase.current = draft;
    setProblem(undefined);
  }

  function sendText(text: string): void {
    if (!text || isReplying || dictating) {
      return;
    }
    setDraft("");
    setProblem(undefined);
    sendUserMessage(text).catch(() => {
      setDraft(text);
      setProblem("The message could not be sent.");
    });
  }

  function send(event: FormEvent): void {
    event.preventDefault();
    sendText(draft.trim());
  }

  function sendOnEnter(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  function closeOnEscape(event: KeyboardEvent<HTMLElement>): void {
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      onClose();
    }
  }

  return (
    <aside
      className="copilot-panel"
      data-slide="copilot"
      data-leaving={leaving}
      inert={leaving !== undefined}
      hidden={hidden}
      aria-labelledby="copilot-title"
      onKeyDown={closeOnEscape}
    >
      <header className="copilot-header">
        <span>
          <h2 id="copilot-title">Console Copilot</h2>
          <small>{status}</small>
        </span>
        <span className="copilot-header-actions">
          {messages.length > 0 && (
            <button
              type="button"
              className="copilot-new"
              disabled={saving}
              onClick={startOver}
            >
              New conversation
            </button>
          )}
          <button
            type="button"
            className="icon-button copilot-close"
            aria-label="Close the Copilot"
            onClick={onClose}
          >
            <img src={closeIcon} alt="" />
          </button>
        </span>
      </header>
      <p className="visually-hidden" aria-live="polite">
        {!isReplying && lastAnswer(messages, repeated.hidden)}
      </p>
      <div className="copilot-messages">
        {messages.length === 0 && !isReplying && (
          <Welcome route={route} onPick={sendText} />
        )}
        {messages.map((message) => (
          <MessageRow
            key={message.key}
            message={message}
            proposals={proposals}
            decide={decide}
            textHidden={repeated.hidden.has(message.key)}
          />
        ))}
        {isReplying && !repeated.replyHidden && <ModelText text={reply} />}
        {messages.length > 0 && !isReplying && (
          <Suggestions suggestions={offered()} onPick={sendText} />
        )}
        <div ref={end} />
      </div>
      {problem && (
        <p className="copilot-failure" role="alert">
          {problem}
        </p>
      )}
      <form className="copilot-composer" onSubmit={send}>
        <span className="copilot-composer-field">
          <textarea
            ref={composer}
            aria-label="Message to the Copilot"
            placeholder="Ask the Copilot"
            rows={2}
            value={draft}
            readOnly={dictating}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={sendOnEnter}
          />
          <textarea
            ref={composerProbe}
            className="copilot-composer-probe"
            aria-hidden="true"
            tabIndex={-1}
            rows={1}
            readOnly
          />
        </span>
        <span className="copilot-composer-actions">
          {capabilities?.dictation === true && (
            <CopilotDictationButton draft={draft} onStart={dictationStarts} onText={showDictated} onRefused={dictationRefused} />
          )}
          <button
            type="submit"
            className="cta-button"
            disabled={isReplying || dictating || draft.trim() === ""}
          >
            Send
          </button>
        </span>
      </form>
    </aside>
  );
}
