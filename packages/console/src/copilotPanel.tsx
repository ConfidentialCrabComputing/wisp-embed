import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type {
  Message,
  ToolsMessage,
} from "@usewisp/embed-react/conversationStore";
import { useConversation } from "@usewisp/embed-react/useConversation";
import { ProposalCard, useProposalDecision } from "./copilotProposalCard.js";
import type { Decide, ProposalDecisions } from "./copilotProposalCard.js";
import type { Proposal } from "./copilotProposals.js";
import { CopilotRichText } from "./copilotRichText.js";

export interface CopilotPanelProps extends ProposalDecisions {
  onClose: () => void;
  proposals: Proposal[];
}

function toolLine(message: ToolsMessage): string {
  const names = message.calls.map((call) => call.name).join(", ");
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
    "This Conversation is too long. Close the Copilot to start a new one.",
  knowledgeBaseUnavailable:
    "The Knowledge Base is unavailable right now. Try again in a moment.",
  conversationDeleted:
    "This Conversation was deleted. Close the Copilot to start a new one.",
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
        <p className="copilot-tools">{toolLine(message)}</p>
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

export function CopilotPanel({
  onClose,
  proposals,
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
    sendUserMessage,
  } = useConversation();
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string>();
  const end = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLInputElement>(null);

  useEffect(() => {
    composer.current?.focus();
  }, []);

  useEffect(() => {
    if (!conversationID) {
      startSession();
    }
  }, [conversationID, startSession]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, reply]);

  function send(event: FormEvent): void {
    event.preventDefault();
    const text = draft.trim();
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

  function closeOnEscape(event: KeyboardEvent<HTMLElement>): void {
    if (event.key === "Escape") {
      onClose();
    }
  }

  return (
    <section
      className="copilot-panel"
      role="dialog"
      aria-labelledby="copilot-title"
      onKeyDown={closeOnEscape}
    >
      <header className="copilot-header">
        <span>
          <h2 id="copilot-title">Console Copilot</h2>
          <small>{status}</small>
        </span>
        <button
          type="button"
          className="quiet"
          aria-label="Close the Copilot"
          onClick={onClose}
        >
          Close
        </button>
      </header>
      <div className="copilot-messages" aria-live="polite">
        {messages.length === 0 && !isReplying && (
          <p className="helper-text">
            Ask about your Assistants, API keys or usage, ask me to open a page,
            or ask me to create or change an Assistant. You accept each change
            before it is saved.
          </p>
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
        <div ref={end} />
      </div>
      {problem && (
        <p className="copilot-failure" role="alert">
          {problem}
        </p>
      )}
      <form className="copilot-composer" onSubmit={send}>
        <input
          ref={composer}
          aria-label="Message to the Copilot"
          placeholder="Show me this month's usage"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button
          type="submit"
          className="cta-button"
          disabled={isReplying || draft.trim() === ""}
        >
          Send
        </button>
      </form>
    </section>
  );
}
