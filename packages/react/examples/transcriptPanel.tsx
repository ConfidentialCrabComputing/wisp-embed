import { memo } from "react";
import type { ConversationStatus } from "@usewisp/embed-react/conversationStatus";
import type { Message, ToolCard } from "@usewisp/embed-react/conversationStore";
import { failureSentence } from "@usewisp/embed-react/failureSentences";
import { useConversation } from "@usewisp/embed-react/useConversation";

export function Transcript() {
  const { messages, reply, isReplying, status, message, retryAt } = useConversation();
  return (
    <section aria-label="Conversation">
      <ol>
        {messages.map((item) => (
          <TranscriptMessage key={item.key} message={item} />
        ))}
        {isReplying && reply !== "" && <li className="assistant">{reply}</li>}
      </ol>
      <TranscriptNotice status={status} code={message} retryAt={retryAt} last={messages.at(-1)} />
    </section>
  );
}

export const TranscriptMessage = memo(function TranscriptMessage({ message }: { message: Message }) {
  if (message.role === "user") {
    return (
      <li className="user">
        <p>{message.text}</p>
        {message.documents.map((document) => (
          <p key={document.documentID}>Attached: {document.name}</p>
        ))}
        {message.images.length > 0 && <p>Images: {message.images.length}</p>}
      </li>
    );
  }
  if (message.role === "tools") {
    return (
      <li className="tools">
        {message.text !== "" && <p>{message.text}</p>}
        <ul>
          {message.calls.map((call) => (
            <li key={call.callID}>
              {call.name}: {callState(call, message.outstanding)}
            </li>
          ))}
        </ul>
      </li>
    );
  }
  return (
    <li className="assistant">
      {message.text !== "" && <p>{message.text}</p>}
      {message.failure !== undefined && <p className="failure">{failureSentence(message.failure)}</p>}
    </li>
  );
});

export function callState(call: ToolCard, outstanding: boolean): string {
  if (call.problem !== undefined) {
    return "not run";
  }
  if (call.outcome !== undefined) {
    return call.outcome.status;
  }
  if (outstanding) {
    return "running";
  }
  return "no result";
}

export function TranscriptNotice({ status, code, retryAt, last }: { status: ConversationStatus; code?: string; retryAt?: string; last?: Message }) {
  if (status === "error") {
    const sentence = failureSentence(code);
    if (last?.role === "assistant" && last.failure !== undefined && failureSentence(last.failure) === sentence) {
      return null;
    }
    return <p role="alert">{sentence}</p>;
  }
  if (status === "limit") {
    return <p role="status">You reached the usage limit. {tryAgain(retryAt)}</p>;
  }
  if (status === "unavailable") {
    return <p role="status">The assistant is unavailable right now. {tryAgain(retryAt)}</p>;
  }
  if (status === "attestation_failed") {
    return <p role="alert">The assistant could not verify its server and stopped. Reload the page to try again.</p>;
  }
  return null;
}

function tryAgain(retryAt: string | undefined): string {
  if (retryAt === undefined) {
    return "Try again in a moment.";
  }
  return `Try again after ${new Date(retryAt).toLocaleString()}.`;
}
