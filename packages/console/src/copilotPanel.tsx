import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type {
  Message,
  ToolsMessage,
} from "@usewisp/embed-react/conversationStore";
import { useConversation } from "@usewisp/embed-react/useConversation";
import type { Route } from "./consoleRoutes.js";
import { ProposalCard, useProposalDecision } from "./copilotProposalCard.js";
import type { Decide, ProposalDecisions } from "./copilotProposalCard.js";
import type { Proposal } from "./copilotProposals.js";
import { CopilotRichText } from "./copilotRichText.js";
import { pageSuggestions } from "./copilotSuggestions.js";
import { suggestFollowUpsTool } from "./copilotTools.js";
import arrowIcon from "./icons/arrowRight.svg";
import closeIcon from "./icons/close.svg";

export type PanelSide = "narrow" | "wide";

export interface CopilotPanelProps extends ProposalDecisions {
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
};

export function failureLabel(reason: string): string {
  return failureLabels[reason] ?? `This answer failed (${reason}).`;
}

function ModelText({ text }: { text: string }) {
  if (!text.trim()) {
    return null;
  }
  return (
    <div className="copilot-message">
      <CopilotRichText text={text} />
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

function MessageRow({
  message,
  proposals,
  decide,
}: {
  message: Message;
  proposals: Proposal[];
  decide: Decide;
}) {
  if (message.role === "user") {
    return (
      <p className="copilot-message copilot-message-user">{message.text}</p>
    );
  }
  if (message.role === "tools") {
    return (
      <>
        <ModelText text={message.text} />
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
      <ModelText text={message.text} />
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

function lastAnswer(messages: readonly Message[]): string {
  const asked = messages.findLastIndex((message) => message.role === "user");
  const answers = messages
    .slice(asked + 1)
    .filter((message) => message.role !== "user" && message.text.trim());
  const text = answers.at(-1)?.text;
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
    startSession,
    endSession,
    sendUserMessage,
  } = useConversation();
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string>();
  const end = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const followUps = followUpsOf(messages);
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

  function sendText(text: string): void {
    if (!text || isReplying) {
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
    if (event.key === "Escape") {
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
            <button type="button" className="copilot-new" onClick={startOver}>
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
        {!isReplying && lastAnswer(messages)}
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
          />
        ))}
        {isReplying && <ModelText text={reply} />}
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
        <textarea
          ref={composer}
          aria-label="Message to the Copilot"
          placeholder="Ask the Copilot"
          rows={2}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={sendOnEnter}
        />
        <button
          type="submit"
          className="cta-button"
          disabled={isReplying || draft.trim() === ""}
        >
          Send
        </button>
      </form>
    </aside>
  );
}
