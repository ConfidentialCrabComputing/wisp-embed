import { useEffect, useState } from "react";
import type { ToolHandler } from "@usewisp/embed-sdk/toolRound";
import type { ClientOptions } from "@usewisp/embed-sdk/client";
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";
import type { ConversationControls } from "@usewisp/embed-react/conversationTypes";
import type { Message } from "@usewisp/embed-react/conversationStore";
import { useConversation } from "@usewisp/embed-react/useConversation";
import { useConversationClientTool } from "@usewisp/embed-react/useConversationClientTool";
import { useDictation } from "@usewisp/embed-react/useDictation";

export interface ReactAppProps {
  serviceURL: string;
  assistantID: string;
  getSessionToken?: ClientOptions["getSessionToken"];
  browserKeyScope?: string;
  browserKeyStore?: ClientOptions["browserKeyStore"];
  handler: ToolHandler;
  onControls: (controls: ConversationControls) => void;
  fetch?: typeof fetch;
}

function Card({ message }: { message: Message }) {
  if (message.role !== "tools") {
    return <li data-role={message.role}>{message.text}</li>;
  }
  return (
    <li data-role="tools">
      {message.calls.map((card) => (
        <span key={card.callID}>{`${card.name}: ${card.outcome?.status ?? "pending"}`}</span>
      ))}
    </li>
  );
}

function PaymentLinks({ handler }: { handler: ToolHandler }) {
  useConversationClientTool("createPaymentLink", handler);
  return null;
}

function Chat({ handler, onControls }: Pick<ReactAppProps, "handler" | "onControls">) {
  const conversation = useConversation();
  const dictation = useDictation();
  const [input, setInput] = useState("");
  useEffect(() => onControls(conversation), [conversation, onControls]);
  useEffect(() => {
    if (dictation.text) {
      setInput(dictation.text);
    }
  }, [dictation.text]);
  return (
    <main>
      <PaymentLinks handler={handler} />
      <ul aria-label="messages">
        {conversation.messages.map((message) => (
          <Card key={message.key} message={message} />
        ))}
      </ul>
      <p aria-label="status">{conversation.status}</p>
      <p aria-label="dictation">{dictation.status}</p>
      <input aria-label="message" value={input} onChange={(event) => setInput(event.target.value)} />
      <button onClick={() => void conversation.sendUserMessage(input).catch(() => undefined)}>Send</button>
      <button onClick={() => void dictation.start()}>Dictate</button>
      <button onClick={dictation.stop}>Stop</button>
    </main>
  );
}

export function ReactApp(props: ReactAppProps) {
  return (
    <ConversationProvider serviceURL={props.serviceURL} assistantID={props.assistantID} getSessionToken={props.getSessionToken} browserKeyScope={props.browserKeyScope} browserKeyStore={props.browserKeyStore} fetch={props.fetch} verification="off">
      <Chat handler={props.handler} onControls={props.onControls} />
    </ConversationProvider>
  );
}
