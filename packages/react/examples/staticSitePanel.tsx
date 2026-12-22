import { useState } from "react";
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
  const { status, messages, reply, isReplying, retryAt, startSession, sendUserMessage, getID } = useConversation();
  const [draft, setDraft] = useState("");

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!getID()) {
      startSession();
    }
    const text = draft;
    setDraft("");
    await sendUserMessage(text);
  };

  return (
    <div>
      {messages.map((message) => (
        <p key={message.key}>{message.text}</p>
      ))}
      {isReplying && <p>{reply}</p>}
      {status === "limit" && retryAt && <p>The Assistant's shared budget is used up. Ask again after {new Date(retryAt).toLocaleTimeString()}.</p>}
      <form onSubmit={send}>
        <textarea value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button type="submit" disabled={isReplying || draft.length === 0}>
          Send
        </button>
      </form>
    </div>
  );
}
