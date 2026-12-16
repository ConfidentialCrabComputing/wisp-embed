import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type { ConversationStatus } from "@usewisp/embed-react/conversationStatus";
import { useConversation } from "@usewisp/embed-react/useConversation";
import { useDictation } from "@usewisp/embed-react/useDictation";
import { DictationButton } from "./dictationButton.js";
import { draftAfterDictation, roomBytesLeft, withDictated } from "./dictationDraft.js";
import type { DictatedText, DraftBase } from "./dictationDraft.js";
import { HistoryList } from "./historyList.js";
import { InvalidDocument } from "@usewisp/embed-sdk/messageDocuments";
import type { PreparedDocument } from "@usewisp/embed-sdk/messageDocuments";
import { DocumentButton, documentProblem, PendingDocuments } from "./documentAttachments.js";
import { AttachButton, messageProblem, PendingImages } from "./imageAttachments.js";
import { MessageList } from "./messageList.js";
import { useSharedContext } from "./pageContext.js";
import { PrivacyPanel } from "./privacyPanel.js";
import { useWidgetCase } from "./widgetCase.js";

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
    stop,
    sendUserMessage,
    sendContextualUpdate,
    prepareDocument,
    removeDocument,
    capabilities,
  } = useConversation();
  const [view, setView] = useState<View>("chat");
  const [draft, setDraft] = useState("");
  const [images, setImages] = useState<File[]>([]);
  const [documents, setDocuments] = useState<PreparedDocument[]>([]);
  const pendingDocuments = documents.filter((document) => document.conversationID === conversationID);
  const [reading, setReading] = useState<{ conversationID: string | undefined; name: string }[]>([]);
  const pendingReading = reading.filter((item) => item.conversationID === conversationID).map((item) => item.name);
  const [problem, setProblem] = useState<string>();
  const widgetCase = useWidgetCase();
  const dictationStatus = useDictation().status;
  const transcribing = dictationStatus === "transcribing";
  const [unconfirmedWarning, setUnconfirmedWarning] = useState<string>();
  const dictationBase = useRef<DraftBase>({ text: "" });
  const maxMessageBytes = capabilities?.maxMessageBytes ?? 0;
  let placeholder = widgetCase.placeholder;
  if (transcribing) {
    placeholder = "Transcribing your recording…";
  }
  const viewing = useSharedContext(conversationID, sendContextualUpdate);

  useEffect(() => {
    if (!conversationID) {
      startSession();
    }
  }, [conversationID, startSession]);

  const dictationStarts = () => {
    dictationBase.current = { text: draft, warning: unconfirmedWarning };
  };

  const showPartialText = useCallback((text: string) => {
    setDraft(withDictated(dictationBase.current.text, text));
  }, []);

  const dictated = useCallback((result: DictatedText) => {
    const update = draftAfterDictation(dictationBase.current, result, maxMessageBytes);
    setDraft(update.text);
    setUnconfirmedWarning(update.warning);
    if (update.problem) {
      setProblem(update.problem);
    }
  }, [maxMessageBytes]);

  const keepDictatedText = () => {
    setUnconfirmedWarning(undefined);
  };

  const send = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || isReplying || pendingReading.length > 0 || unconfirmedWarning !== undefined || dictationStatus !== "idle") {
      return;
    }
    const attached = images;
    const attachedDocuments = pendingDocuments;
    setDraft("");
    setImages([]);
    setDocuments([]);
    setProblem(undefined);
    setView("chat");
    sendUserMessage(trimmed, { images: attached, documents: attachedDocuments }).catch((error: unknown) => {
      setDraft(trimmed);
      setImages(attached);
      setDocuments(attachedDocuments);
      setProblem(messageProblem(error));
    });
  };

  const addDocuments = (files: File[]) => {
    const taken = files.slice(0, Math.max(documentLimit - pendingDocuments.length - pendingReading.length, 0));
    setProblem(undefined);
    if (taken.length < files.length) {
      setProblem(documentProblem(new InvalidDocument("tooManyDocuments")));
    }
    for (const file of taken) {
      const item = { conversationID, name: file.name };
      setReading((current) => [...current, item]);
      prepareDocument(file, file.name)
        .then((prepared) => setDocuments((current) => [...current, prepared]))
        .catch((error: unknown) => setProblem(documentProblem(error)))
        .finally(() => setReading((current) => current.filter((each) => each !== item)));
    }
  };

  const dropDocument = (document: PreparedDocument) => {
    setDocuments((current) => current.filter((item) => item !== document));
    void removeDocument(document).catch(() => undefined);
  };

  const documentLimit = capabilities?.documents?.maxDocumentsPerMessage ?? 0;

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
    if (target !== conversationID) {
      startSession({ conversationID: target, cancelRunning: true });
    }
    setView("chat");
  };

  const fresh = () => {
    startSession({ cancelRunning: true });
    setView("chat");
  };

  return (
    <section className="wisp-panel" aria-label={widgetCase.title}>
      <header className="wisp-header">
        <div className="wisp-header-top">
          <span className="wisp-wordmark" role="img" aria-label="Wisp" />
          {!verified && <span className="wisp-local-chip">Local demo · verification off</span>}
          {verified && status === "connected" && <span className="wisp-local-chip">Enclave verified</span>}
          {!widgetCase.docked && (
            <button type="button" className="wisp-icon-button" aria-label="Close the assistant" onClick={onClose}>
              ×
            </button>
          )}
        </div>
        <div className="wisp-header-title">{widgetCase.title}</div>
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
        {view === "privacy" && <PrivacyPanel product={widgetCase.product} verified={verified} connected={status === "connected"} />}
        {view === "chat" && messages.length === 0 && !isReplying && (
          <div className="wisp-welcome">
            <div className="wisp-welcome-title">{widgetCase.welcomeTitle}</div>
            <p>{widgetCase.welcomeText}</p>
            <div className="wisp-suggestions">
              {widgetCase.suggestions(viewing !== undefined).map((suggestion) => (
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
          <strong>{viewing}</strong> · shared with the assistant
        </div>
      )}
      {problem && <div className="wisp-composer-problem">{problem}</div>}
      {unconfirmedWarning && (
        <div className="wisp-composer-problem">
          {unconfirmedWarning}
          <button type="button" className="wisp-composer-keep" onClick={keepDictatedText}>
            Keep this text
          </button>
        </div>
      )}
      <PendingImages files={images} onChange={attach} />
      <PendingDocuments documents={pendingDocuments} reading={pendingReading} onRemove={dropDocument} />
      <form className="wisp-composer" onSubmit={submit}>
        {capabilities?.images.readable && <AttachButton limits={capabilities.images} files={images} onChange={attach} />}
        {documentLimit > 0 && <DocumentButton disabled={pendingDocuments.length + pendingReading.length >= documentLimit} onFiles={addDocuments} />}
        <textarea
          value={draft}
          rows={1}
          placeholder={placeholder}
          readOnly={dictationStatus !== "idle"}
          aria-busy={transcribing}
          aria-label="Message"
          onChange={(event) => {
            setDraft(event.target.value);
            keepDictatedText();
          }}
          onKeyDown={onKeyDown}
        />
        {capabilities?.dictation !== false && <DictationButton ready={capabilities !== undefined} spokenLanguage={widgetCase.spokenLanguage} roomBytes={roomBytesLeft(draft, maxMessageBytes)} onStart={dictationStarts} onPartialText={showPartialText} onText={dictated} />}
        {isReplying && (
          <button type="button" className="wisp-send" aria-label="Stop" onClick={() => void stop()}>
            <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true">
              <rect x="5" y="5" width="14" height="14" rx="2.5" />
            </svg>
          </button>
        )}
        {!isReplying && (
          <button
            type="submit"
            className="wisp-send"
            disabled={!draft.trim() || pendingReading.length > 0 || unconfirmedWarning !== undefined || dictationStatus !== "idle"}
            aria-label="Send"
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 19V5M5 12l7-7 7 7" />
            </svg>
          </button>
        )}
      </form>
      <footer className="wisp-footer">
        <span>Powered by</span>
        <span className="wisp-footer-mark" role="img" aria-label="Wisp" />
        <span>·</span>
        <span>AI that keeps your secrets.</span>
      </footer>
    </section>
  );
}
