import { useEffect, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type { ConversationStatus } from "@wisp-embed/react/conversationStatus";
import { useConversation } from "@wisp-embed/react/useConversation";
import { DictationButton } from "./dictationButton.js";
import { HistoryList } from "./historyList.js";
import { AttachButton, messageProblem, PendingImages } from "./imageAttachments.js";
import { MessageList } from "./messageList.js";
import { useSharedInvoice } from "./pageContext.js";
import { PrivacyPanel } from "./privacyPanel.js";

type View = "chat" | "history" | "privacy";

const tabs: [View, string][] = [
  ["chat", "Chat"],
  ["history", "History"],
  ["privacy", "Privacy"],
];

const statusLabels: Record<ConversationStatus, string> = {
  disconnected: "Ready",
  connecting: "Opening conversation…",
  connected: "Online",
  error: "Something went wrong",
  limit: "Limit reached",
  unavailable: "Temporarily unavailable",
  attestation_failed: "Verification failed",
};

const suggestions = [
  "What's overdue right now?",
  "Remind the client with the oldest overdue invoice",
  "How do I invoice an EU business without VAT?",
  "Can my clients pay by card?",
];

function suggestionsFor(viewing: boolean): string[] {
  if (viewing) {
    return ["What about the invoice I'm viewing?", "Remind this client", ...suggestions.slice(0, 2)];
  }
  return suggestions;
}

function tabClass(view: View, current: View): string {
  if (view === current) {
    return "wisp-tab wisp-tab-active";
  }
  return "wisp-tab";
}

export function AssistantPanel({ verified, onClose }: { verified: boolean; onClose: () => void }) {
  const {
    status,
    messages,
    reply,
    isReplying,
    conversationID,
    startSession,
    sendUserMessage,
    sendContextualUpdate,
    capabilities,
  } = useConversation();
  const [view, setView] = useState<View>("chat");
  const [draft, setDraft] = useState("");
  const [images, setImages] = useState<File[]>([]);
  const [problem, setProblem] = useState<string>();
  const viewing = useSharedInvoice(conversationID, sendContextualUpdate);

  useEffect(() => {
    if (!conversationID) {
      startSession();
    }
  }, [conversationID, startSession]);

  const send = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || isReplying) {
      return;
    }
    const attached = images;
    setDraft("");
    setImages([]);
    setProblem(undefined);
    setView("chat");
    sendUserMessage(trimmed, { images: attached }).catch((error: unknown) => {
      setDraft(trimmed);
      setImages(attached);
      setProblem(messageProblem(error));
    });
  };

  const attach = (files: File[], reason?: string) => {
    setImages(files);
    setProblem(reason);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    send(draft);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send(draft);
    }
  };

  const open = (target: string) => {
    startSession({ conversationID: target });
    setView("chat");
  };

  const fresh = () => {
    startSession();
    setView("chat");
  };

  return (
    <section className="wisp-panel" aria-label="Tallyfox assistant">
      <header className="wisp-header">
        <div className="wisp-header-top">
          <span className="wisp-wordmark" role="img" aria-label="Wisp" />
          {!verified && <span className="wisp-local-chip">Local demo · verification off</span>}
          {verified && status === "connected" && <span className="wisp-local-chip">Enclave verified</span>}
          <button
            type="button"
            className="wisp-icon-button"
            aria-label="Close the assistant"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="wisp-header-title">Tallyfox Assistant</div>
        <div className={`wisp-status wisp-status-${status}`}>
          <span className="wisp-status-dot" />
          {statusLabels[status]}
        </div>
        <nav className="wisp-tabs">
          {tabs.map(([target, label]) => (
            <button
              type="button"
              key={target}
              className={tabClass(target, view)}
              onClick={() => setView(target)}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className="wisp-tab wisp-tab-new"
            onClick={fresh}
          >
            + New chat
          </button>
        </nav>
      </header>
      <div className="wisp-body">
        {view === "history" && <HistoryList onOpen={open} />}
        {view === "privacy" && <PrivacyPanel verified={verified} connected={status === "connected"} />}
        {view === "chat" && messages.length === 0 && !isReplying && (
          <div className="wisp-welcome">
            <div className="wisp-welcome-title">
              How can I help with your invoices?
            </div>
            <p>
              I can read your invoices on this page, prepare payment reminders
              you approve, and answer from the Tallyfox help center.
            </p>
            <div className="wisp-suggestions">
              {suggestionsFor(viewing !== undefined).map((suggestion) => (
                <button
                  type="button"
                  key={suggestion}
                  className="wisp-suggestion"
                  onClick={() => send(suggestion)}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        )}
        {view === "chat" && (
          <MessageList
            messages={messages}
            reply={reply}
            isReplying={isReplying}
          />
        )}
      </div>
      {viewing && (
        <div className="wisp-context-chip">
          Viewing <strong>{viewing.number}</strong> · shared with the assistant
        </div>
      )}
      {problem && <div className="wisp-composer-problem">{problem}</div>}
      <PendingImages files={images} onChange={attach} />
      <form className="wisp-composer" onSubmit={submit}>
        {capabilities?.images.readable && <AttachButton limits={capabilities.images} files={images} onChange={attach} />}
        <textarea
          value={draft}
          rows={1}
          placeholder="Ask about invoices, payments, VAT…"
          aria-label="Message"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {capabilities?.dictation && <DictationButton onText={setDraft} />}
        <button
          type="submit"
          className="wisp-send"
          disabled={!draft.trim() || isReplying}
          aria-label="Send"
        >
          ↑
        </button>
      </form>
      <footer className="wisp-footer">
        <span>Powered by</span>
        <span className="wisp-footer-mark" role="img" aria-label="Wisp" />
        <span className="wisp-footer-sep">·</span>
        <span>AI that keeps your secrets.</span>
      </footer>
    </section>
  );
}
