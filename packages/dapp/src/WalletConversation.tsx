import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { ConversationPage } from "@usewisp/embed-protocol/conversation";
import type { Message, ToolCard } from "@usewisp/embed-react/conversationStore";
import { useConversation } from "@usewisp/embed-react/useConversation";
import { useConversationClientTool } from "@usewisp/embed-react/useConversationClientTool";
import type { PortfolioSource } from "./config.js";
import { errorMessage } from "./errorMessage.js";
import { isWaiting, limitNotice } from "./limitNotice.js";
import { portfolioTool, readPortfolio } from "./portfolio.js";
import { shortAddress } from "./wallets.js";
import type { Wallet, WalletProvider } from "./wallets.js";

interface WalletConversationProps {
  wallet: Wallet;
  source: PortfolioSource;
  provider: WalletProvider | undefined;
}

type Summary = ConversationPage["conversations"][number];

const maxTimerMs = 2 ** 31 - 1;

function captionOf(card: ToolCard): string {
  if (card.outcome) {
    return "sent to the Assistant";
  }
  return "running";
}

export function MessageView({ message }: { message: Message }) {
  if (message.role === "assistant" && message.failure) {
    return (
      <li data-role="assistant">
        {message.text}
        <small className="failure">The answer stopped: {message.failure}</small>
      </li>
    );
  }
  if (message.role !== "tools") {
    return <li data-role={message.role}>{message.text}</li>;
  }
  return (
    <li data-role="tools">
      {message.calls.map((card) => (
        <figure key={card.callID}>
          <figcaption>
            {card.name}: {captionOf(card)}
          </figcaption>
          {card.outcome?.status === "ok" && <pre>{JSON.stringify(card.outcome.result, null, 2)}</pre>}
          {card.outcome && card.outcome.status !== "ok" && <pre>{card.outcome.message}</pre>}
        </figure>
      ))}
    </li>
  );
}

export function WalletConversation({ wallet, source, provider }: WalletConversationProps) {
  const conversation = useConversation();
  const { status, retryAt, limitScope, messages, reply, isReplying, conversationID } = conversation;
  const [draft, setDraft] = useState("");
  const [listed, setListed] = useState<Summary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [problem, setProblem] = useState("");
  const [historyProblem, setHistoryProblem] = useState("");
  const [clock, setClock] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [paging, setPaging] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const generation = useRef(0);

  useConversationClientTool(portfolioTool.name, () => readPortfolio(source, wallet, provider));

  const load = (cursor?: string) => {
    if (!cursor) {
      generation.current += 1;
      setRefreshing(true);
    }
    const started = generation.current;
    const current = () => started === generation.current;
    return conversation
      .listConversations({ cursor })
      .then((page) => {
        if (!current()) {
          return;
        }
        setListed((shown) => {
          if (cursor) {
            return [...shown, ...page.conversations];
          }
          return page.conversations;
        });
        setNextCursor(page.nextCursor);
        setLoaded(true);
        setHistoryProblem("");
      })
      .catch((error: unknown) => {
        if (current()) {
          setHistoryProblem(`The history did not load: ${errorMessage(error)}`);
        }
      })
      .finally(() => {
        if (!cursor && current()) {
          setRefreshing(false);
        }
      });
  };

  const refresh = () => load();

  const more = () => {
    setPaging(true);
    void load(nextCursor).finally(() => setPaging(false));
  };

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    const delayMs = Date.parse(retryAt ?? "") - Date.now();
    if (!(delayMs > 0)) {
      return;
    }
    const timer = setTimeout(() => setClock(Date.now()), Math.min(delayMs, maxTimerMs));
    return () => clearTimeout(timer);
  }, [retryAt, clock]);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (draft.trim().length === 0) {
      return;
    }
    if (!conversation.getID()) {
      conversation.startSession();
    }
    const text = draft;
    setDraft("");
    setProblem("");
    const outcome = await conversation.sendUserMessage(text).catch((error: unknown) => {
      setProblem(`The message was not sent: ${errorMessage(error)}`);
      return undefined;
    });
    if (outcome?.status !== "completed") {
      setDraft((typed) => typed || text);
    }
    await refresh();
  };

  const remove = async (summary: Summary) => {
    setProblem("");
    await conversation.deleteConversation(summary.conversationID).catch((error: unknown) => setProblem(`The Conversation was not deleted: ${errorMessage(error)}`));
    await refresh();
  };

  return (
    <div className="conversation">
      <aside>
        <h2>Conversations of {shortAddress(wallet.address)}</h2>
        <button type="button" onClick={() => conversation.endSession({ cancelRunning: true })}>
          New conversation
        </button>
        <ul aria-label="history">
          {listed.map((summary) => (
            <li key={summary.conversationID} aria-current={summary.conversationID === conversationID}>
              <button type="button" onClick={() => conversation.startSession({ conversationID: summary.conversationID, cancelRunning: true })}>
                {summary.title ?? "Untitled"}
              </button>
              <button type="button" aria-label={`Delete ${summary.title ?? "Untitled"}`} onClick={() => void remove(summary)}>
                Delete
              </button>
            </li>
          ))}
        </ul>
        {historyProblem && (
          <div className="notice">
            <p>{historyProblem}</p>
            <button type="button" disabled={refreshing} onClick={() => void refresh()}>
              Load the history again
            </button>
          </div>
        )}
        {loaded && listed.length === 0 && <p className="empty">No Conversation yet for this wallet.</p>}
        {nextCursor && (
          <button type="button" disabled={refreshing || paging} onClick={more}>
            Load more
          </button>
        )}
      </aside>
      <section>
        <ul aria-label="messages">
          {messages.map((message) => (
            <MessageView key={message.key} message={message} />
          ))}
          {isReplying && reply && <li data-role="assistant">{reply}</li>}
        </ul>
        {problem && <p className="notice">{problem}</p>}
        {status === "error" && (
          <p className="notice" role="alert">
            The last request to the assistant failed: {conversation.message}
          </p>
        )}
        {status === "unavailable" && (
          <p className="notice" role="alert">
            The assistant is unavailable for now. Try again in a moment.
          </p>
        )}
        {status === "attestation_failed" && (
          <p className="notice" role="alert">
            The assistant could not verify its server and stopped. Reload the page to try again.
          </p>
        )}
        {status === "limit" && (
          <p className="notice" role="alert">
            {limitNotice(limitScope, retryAt)}
          </p>
        )}
        <form onSubmit={(event) => void send(event)}>
          <input aria-label="Your question" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="What does this wallet hold?" />
          <button type="submit" disabled={status === "attestation_failed" || isReplying || draft.trim().length === 0 || isWaiting(retryAt, Date.now())}>
            Send
          </button>
        </form>
      </section>
    </div>
  );
}
