import { useEffect, useState } from "react";
import type { ConversationPage } from "@usewisp/embed-protocol/conversation";
import { useConversation } from "@usewisp/embed-react/useConversation";

type Summary = ConversationPage["conversations"][number];

const timeFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

function itemClass(active: boolean): string {
  if (active) {
    return "wisp-history-item wisp-history-active";
  }
  return "wisp-history-item";
}

export function HistoryList({
  onOpen,
}: {
  onOpen: (conversationID: string) => void;
}) {
  const { listConversations, deleteConversation, conversationID } =
    useConversation();
  const [conversations, setConversations] = useState<Summary[]>();
  const [failure, setFailure] = useState("");

  const refresh = () => {
    listConversations()
      .then((page) => setConversations(page.conversations))
      .catch((error: unknown) => setFailure(String(error)));
  };

  useEffect(refresh, [listConversations]);

  const remove = (target: string) => {
    deleteConversation(target)
      .then(refresh)
      .catch((error: unknown) => setFailure(String(error)));
  };

  if (failure) {
    return (
      <div className="wisp-empty">
        Your history could not be read: {failure}
      </div>
    );
  }
  if (!conversations) {
    return <div className="wisp-empty">Reading your conversations…</div>;
  }
  if (conversations.length === 0) {
    return (
      <div className="wisp-empty">
        No conversations yet. They appear here after your first message.
      </div>
    );
  }
  return (
    <ul className="wisp-history">
      {conversations.map((conversation) => (
        <li
          key={conversation.conversationID}
          className={itemClass(conversation.conversationID === conversationID)}
        >
          <button
            type="button"
            className="wisp-history-open"
            onClick={() => onOpen(conversation.conversationID)}
          >
            <span className="wisp-history-title">
              {conversation.title ?? "Untitled conversation"}
            </span>
            <span className="wisp-history-time">
              {timeFormat.format(new Date(conversation.lastMessageAt))}
            </span>
          </button>
          <button
            type="button"
            className="wisp-history-delete"
            aria-label={`Delete ${conversation.title ?? "conversation"}`}
            onClick={() => remove(conversation.conversationID)}
          >
            Delete
          </button>
        </li>
      ))}
    </ul>
  );
}
