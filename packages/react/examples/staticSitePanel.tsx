import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { useConversation } from "@usewisp/embed-react/useConversation";
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";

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

function ConversationPanel() {
  const { status, messages, reply, isReplying, retryAt, limitScope, startSession, sendUserMessage, getID, listConversations } = useConversation();
  const [draft, setDraft] = useState("");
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
    void listConversations()
      .then((page) => {
        const latest = page.conversations[0];
        if (latest && !getID()) {
          startSession({ conversationID: latest.conversationID });
        }
      })
      .catch(() => undefined);
  }, [listConversations, getID, startSession]);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!getID()) {
      startSession();
    }
    const text = draft;
    setDraft("");
    try {
      const outcome = await sendUserMessage(text);
      if (outcome.status === "failed" || outcome.status === "limit") {
        setDraft((current) => current || text);
      }
    } catch {
      setDraft((current) => current || text);
    }
  };

  const limited = limitedUntil(status, retryAt);
  return (
    <div>
      {messages.map((message) => (
        <p key={message.key}>{message.text}</p>
      ))}
      {isReplying && <p>{reply}</p>}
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
