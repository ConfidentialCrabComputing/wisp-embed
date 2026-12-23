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
        {messages.map((item, index) => (
          <TranscriptMessage key={item.key} message={item} last={index === messages.length - 1} />
        ))}
        {isReplying && reply !== "" && <li className="assistant">{reply}</li>}
      </ol>
      <TranscriptNotice status={status} code={message} retryAt={retryAt} isReplying={isReplying} last={messages.at(-1)} />
    </section>
  );
}

export const TranscriptMessage = memo(function TranscriptMessage({ message, last = false }: { message: Message; last?: boolean }) {
  if (message.role === "user") {
    return (
      <li className="endUser">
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
      {message.failure !== undefined && (
        <p className="failure" role={announced(message, last)}>
          {failureSentence(message.failure)}
        </p>
      )}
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

function announced(message: Message, last: boolean): "alert" | undefined {
  if (last && message.source === "currentClient") {
    return "alert";
  }
  return undefined;
}

export function TranscriptNotice({ status, code, retryAt, isReplying, last }: { status: ConversationStatus; code?: string; retryAt?: string; isReplying: boolean; last?: Message }) {
  const notice = noticeOf(status, code, retryAt);
  if (notice === undefined) {
    return null;
  }
  if (notice.failure && (isReplying || saysTheFailure(last))) {
    return null;
  }
  return <p role={notice.role}>{notice.text}</p>;
}

function saysTheFailure(last: Message | undefined): boolean {
  return last?.role === "assistant" && last.failure !== undefined && last.failure !== "refused";
}

function noticeOf(status: ConversationStatus, code: string | undefined, retryAt: string | undefined): { role: "alert" | "status"; text: string; failure: boolean } | undefined {
  if (status === "error") {
    return { role: "alert", text: failureSentence(code), failure: true };
  }
  if (status === "attestation_failed") {
    return { role: "alert", text: failureSentence("attestationFailed"), failure: true };
  }
  if (status === "limit") {
    return { role: "status", text: `You reached the usage limit. ${tryAgain(retryAt)}`, failure: false };
  }
  if (status === "unavailable") {
    return { role: "status", text: `The assistant is unavailable right now. ${tryAgain(retryAt)}`, failure: false };
  }
  return undefined;
}

function tryAgain(retryAt: string | undefined): string {
  if (retryAt === undefined) {
    return "Try again in a moment.";
  }
  return `Try again after ${new Date(retryAt).toLocaleString()}.`;
}
