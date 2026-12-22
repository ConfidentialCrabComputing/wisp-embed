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
        <Chat />
      </ConversationProvider>
    </section>
  );
}

function Chat() {
  const { status, messages, reply, isReplying, retryAt, limitScope, startSession, sendUserMessage, getID } = useConversation();
  const [draft, setDraft] = useState("");
  const [now, setNow] = useState(() => Date.now());
  let limitedUntil = 0;
  if (status === "limit" && retryAt) {
    limitedUntil = Date.parse(retryAt);
  }

  useEffect(() => {
    if (limitedUntil <= now) {
      return;
    }
    const timer = setTimeout(() => setNow(Date.now()), Math.min(limitedUntil - now, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [limitedUntil, now]);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!getID()) {
      startSession();
    }
    const text = draft;
    setDraft("");
    const outcome = await sendUserMessage(text);
    if (outcome.status === "failed") {
      setDraft(text);
    }
  };

  return (
    <div>
      {messages.map((message) => (
        <p key={message.key}>{message.text}</p>
      ))}
      {isReplying && <p>{reply}</p>}
      {limitedUntil > now && limitScope?.startsWith("assistant") && <p>The Assistant's shared budget is used up. Ask again after {new Date(limitedUntil).toLocaleTimeString()}.</p>}
      {limitedUntil > now && !limitScope?.startsWith("assistant") && <p>You reached a limit. Ask again after {new Date(limitedUntil).toLocaleTimeString()}.</p>}
      <form onSubmit={send}>
        <textarea value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button type="submit" disabled={isReplying || draft.length === 0 || limitedUntil > now}>
          Send
        </button>
      </form>
    </div>
  );
}
