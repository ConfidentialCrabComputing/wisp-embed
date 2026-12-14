import { useEffect, useRef } from "react";
import type { Message } from "@usewisp/embed-react/conversationStore";
import { MessageDocuments } from "./documentAttachments.js";
import { MessageImages } from "./messageImages.js";
import { RichText } from "./richText.js";
import { ToolCards } from "./toolCards.js";

const failureLabels: Record<string, string> = {
  modelUnavailable:
    "The model is unavailable right now. Try again in a moment.",
  conversationDeleted: "This conversation was deleted.",
  interrupted: "This answer was interrupted.",
};

function failureLabel(reason: string): string {
  return failureLabels[reason] ?? `This answer failed (${reason}).`;
}

function awaitingTools(messages: readonly Message[]): boolean {
  const last = messages.at(-1);
  return last?.role === "tools" && last.outstanding;
}

function MessageView({ message }: { message: Message }) {
  if (message.role === "user") {
    return (
      <div className="wisp-message wisp-message-user">
        <MessageImages images={message.images} />
        <MessageDocuments documents={message.documents} />
        {message.text}
      </div>
    );
  }
  if (message.role === "tools") {
    return (
      <div className="wisp-message wisp-message-assistant">
        {message.text && <RichText text={message.text} />}
        <ToolCards calls={message.calls} />
      </div>
    );
  }
  return (
    <div className="wisp-message wisp-message-assistant">
      <RichText text={message.text} />
      {message.failure && (
        <div className="wisp-failure">{failureLabel(message.failure)}</div>
      )}
    </div>
  );
}

export function MessageList({
  messages,
  reply,
  isReplying,
}: {
  messages: readonly Message[];
  reply: string;
  isReplying: boolean;
}) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, reply, isReplying]);
  return (
    <div className="wisp-messages" aria-live="polite">
      {messages.map((message) => (
        <MessageView key={message.key} message={message} />
      ))}
      {isReplying && reply && (
        <div className="wisp-message wisp-message-assistant wisp-streaming">
          <RichText text={reply} />
        </div>
      )}
      {isReplying && !reply && !awaitingTools(messages) && (
        <div className="wisp-typing" aria-label="The assistant is answering">
          <span />
          <span />
          <span />
        </div>
      )}
      <div ref={end} />
    </div>
  );
}
