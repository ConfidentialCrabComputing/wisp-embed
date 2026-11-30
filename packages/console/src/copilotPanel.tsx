import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type { Message } from "@usewisp/embed-react/conversationStore";
import { useConversation } from "@usewisp/embed-react/useConversation";

export interface CopilotPanelProps {
  onClose: () => void;
}

function toolLine(message: Extract<Message, { role: "tools" }>): string {
  const names = message.calls.map((call) => call.name).join(", ");
  if (message.outstanding) {
    return `Running ${names}…`;
  }
  return `Ran ${names}`;
}

function MessageRow({ message }: { message: Message }) {
  if (message.role === "tools") {
    return (
      <>
        {message.text && <p className="copilot-message">{message.text}</p>}
        <p className="copilot-tools">{toolLine(message)}</p>
      </>
    );
  }
  let className = "copilot-message";
  if (message.role === "user") {
    className += " copilot-message-user";
  }
  return (
    <>
      {message.text && <p className={className}>{message.text}</p>}
      {message.role === "assistant" && message.failure && (
        <p className="copilot-failure" role="alert">
          The answer stopped: {message.failure}
        </p>
      )}
    </>
  );
}

export function CopilotPanel({ onClose }: CopilotPanelProps) {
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
          <small>Local MVP · {status}</small>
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
            Ask about your Assistants, API keys or usage, or ask me to open a
            page.
          </p>
        )}
        {messages.map((message) => (
          <MessageRow key={message.key} message={message} />
        ))}
        {isReplying && reply && <p className="copilot-message">{reply}</p>}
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
