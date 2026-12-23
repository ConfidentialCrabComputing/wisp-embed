import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { useConversation } from "@usewisp/embed-react/useConversation";
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";
import { InvalidMessage } from "@usewisp/embed-sdk/messageImages";
import { RequestFailed } from "@usewisp/embed-sdk/transport";

const serviceURL = "https://api.embed.usewisp.io";
const assistantID = "<public Assistant ID>";

export interface ConnectedWallet {
  chainID: number;
  address: string;
}

export function StaticSitePanel(props: { wallet: ConnectedWallet | undefined }) {
  const [unkeptScope, setUnkeptScope] = useState<string>();
  if (!props.wallet) {
    return <p>Connect a wallet to see its Conversations.</p>;
  }
  const walletScope = `eip155:${props.wallet.chainID}:${props.wallet.address.toLowerCase()}`;
  return (
    <section>
      {unkeptScope === walletScope && <p role="status">This browser did not keep this wallet's key. The Conversations of this visit may not come back after a reload.</p>}
      <ConversationProvider serviceURL={serviceURL} assistantID={assistantID} browserKeyScope={walletScope} onBrowserKeyStorageUnavailable={() => setUnkeptScope(walletScope)}>
        <ConversationPanel />
      </ConversationProvider>
    </section>
  );
}

function limitedUntil(status: string, retryAt: string | undefined): boolean {
  return status === "limit" && retryAt !== undefined && Date.parse(retryAt) > Date.now();
}

function isSharedLimit(scope: string | undefined): boolean {
  return scope === "organizationMonth" || scope?.startsWith("assistant") === true;
}

function failureNotice(code: string, retryAt: string | undefined): string {
  if (retryAt) {
    return `The message failed (${code}). Ask again after ${new Date(retryAt).toLocaleString()}.`;
  }
  return `The message failed (${code}).`;
}

function loadNotice(error: unknown): string {
  if (error instanceof RequestFailed) {
    return `Your earlier Conversations could not be loaded (${error.code ?? error.reason}).`;
  }
  return "Your earlier Conversations could not be loaded.";
}

function errorNotice(error: unknown): string {
  if (error instanceof RequestFailed) {
    return failureNotice(error.code ?? error.reason, error.retryAt);
  }
  if (error instanceof InvalidMessage) {
    return "The message is too long. Shorten it and send it again.";
  }
  return "Something went wrong. Try again.";
}

function ConversationPanel() {
  const { status, messages, reply, isReplying, isInitializing, retryAt, limitScope, startSession, sendUserMessage, getID, resumeLatestConversation } = useConversation();
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState<string>();
  const [clock, setClock] = useState(0);

  useEffect(() => {
    const delayMs = Date.parse(retryAt ?? "") - Date.now();
    if (!(delayMs > 0)) {
      return;
    }
    const timer = setTimeout(() => setClock(Date.now()), Math.min(delayMs, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [retryAt, clock]);

  useEffect(() => {
    resumeLatestConversation().catch((error: unknown) => setNotice(loadNotice(error)));
  }, [resumeLatestConversation]);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const text = draft;
    setDraft("");
    setNotice(undefined);
    try {
      const resumed = await resumeLatestConversation().catch((error: unknown) => {
        if (error instanceof RequestFailed && error.reason === "aborted") {
          throw error;
        }
        return "failed";
      });
      if (resumed !== "resumed" && !getID()) {
        startSession();
      }
      const outcome = await sendUserMessage(text);
      if (outcome.status === "failed") {
        setNotice(failureNotice(outcome.code ?? outcome.reason, outcome.retryAt));
      }
      if (outcome.status === "failed" || outcome.status === "limit") {
        setDraft((current) => current || text);
      }
    } catch (error) {
      setNotice(errorNotice(error));
      setDraft((current) => current || text);
    }
  };

  const limited = limitedUntil(status, retryAt);
  return (
    <div>
      {messages.map((message) => (
        <p key={message.key}>{message.text}</p>
      ))}
      {isInitializing && <p role="status">Opening your latest Conversation…</p>}
      {isReplying && <p>{reply}</p>}
      {notice && <p role="alert">{notice}</p>}
      {limited && isSharedLimit(limitScope) && <p>The shared budget is used up for every visitor. Ask again after {new Date(retryAt ?? "").toLocaleString()}.</p>}
      {limited && !isSharedLimit(limitScope) && <p>You reached a limit. Ask again after {new Date(retryAt ?? "").toLocaleString()}.</p>}
      <form onSubmit={send}>
        <textarea value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button type="submit" disabled={isReplying || draft.length === 0 || limited}>
          Send
        </button>
      </form>
    </div>
  );
}
