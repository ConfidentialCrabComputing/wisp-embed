---
description: "Conversation history: list, reopen and delete Conversations, set how long they are kept, and erase an End User from your backend."
sidebar_label: "Conversation history"
---

# Conversation history

Every Conversation is stored, encrypted, under the End User's ID and the Assistant. Where the End User finds their history again depends on the Assistant's [access mode](guarantee.md#access-modes):

| Access mode | The history follows |
|---|---|
| `endUser` | The End User, on any device where they sign in to your product |
| `browserKey` | The End User in one browser: each browser where they sign in has a history of its own. Cleared site data starts an empty history. [One history per browser](session-tokens.md#one-history-per-browser) |
| `noBackend` | The Browser Key, and the scope when the page gives one: one history per browser profile, or per wallet in that browser. Cleared site data starts an empty history. [The Browser Key](static-sites.md#the-browser-key) |

## In the page

```tsx
export function History() {
  const { listConversations, startSession, deleteConversation } = useConversationControls();
  const [page, setPage] = useState<ConversationPage>();
  useEffect(() => {
    listConversations().then(setPage, () => undefined);
  }, [listConversations]);
  return (
    <ul>
      {page?.conversations.map((conversation) => (
        <li key={conversation.conversationID}>
          <button type="button" onClick={() => startSession({ conversationID: conversation.conversationID })}>
            {conversation.title ?? "New conversation"}
          </button>
          <button type="button" onClick={() => void deleteConversation(conversation.conversationID)}>
            Delete
          </button>
        </li>
      ))}
    </ul>
  );
}
```

| Action | What it does |
|---|---|
| `listConversations({ cursor? })` | A page of 20 Conversations, the latest activity first: `{ conversations: [{ conversationID, title, createdAt, lastMessageAt }], nextCursor? }`. Pass `nextCursor` for the next page |
| `startSession({ conversationID })` | Reopens a Conversation and loads its messages |
| `startSession()` | Starts a new one |
| `deleteConversation(conversationID)` | Deletes it at once. Deleting the open Conversation also closes it in the page |

**Titles.** A Conversation is titled at once with the start of its first message. After the first answer, the model writes a short title in the background, so list again to show it.

A Conversation with no message yet is not listed.

## Reopen the latest Conversation

To open the panel on the End User's latest Conversation, call `resumeLatestConversation()` once, for example in an effect:

```tsx
export function useLatestConversation(): (text: string) => Promise<TurnOutcome> {
  const { resumeLatestConversation, getID, startSession, sendUserMessage } = useConversation();
  useEffect(() => {
    resumeLatestConversation().catch(() => undefined);
  }, [resumeLatestConversation]);
  return async (text) => {
    const outcome = await resumeLatestConversation().catch((error: unknown) => {
      if (error instanceof RequestFailed && error.reason === "aborted") {
        throw error;
      }
      return "failed";
    });
    if (outcome !== "resumed" && !getID()) {
      startSession();
    }
    return sendUserMessage(text);
  };
}
```

It lists the Conversations and reopens the latest one in one step:

| Case | What it does |
|---|---|
| The End User has Conversations | Reopens the latest one and resolves `"resumed"` |
| The End User has none | Opens nothing and resolves `"empty"` |
| A Conversation is already open | Resolves `"resumed"` at once and sends no request |
| It already listed on this connection, no Conversation is open, and `endSession()` was not called since | Resolves `"empty"` at once and sends no request. After `endSession()` it lists again |
| It is called again before it ends | Returns the same promise. A double effect of React `StrictMode` lists once |
| The list fails | Rejects with the error. `onError` gets it and `status` is `error` |
| The provider reconnects during the list | Lists again on the new connection |
| `startSession()` or `endSession()` is called during the list | That call wins. `resumeLatestConversation()` rejects with `aborted` |

`isInitializing` is `true` from the call until the latest Conversation starts to reopen, the list is known to be empty, or the resume fails or is aborted. During that time `status` is `connecting`, unless the client reports a limit, an unavailable service or a failed verification. It stays `connecting` while the reopened Conversation loads its messages.

Before a send, call `resumeLatestConversation()` again, as the hook above does: it returns the running promise, or answers at once when the list already ran. Start a new Conversation when it does not resolve `"resumed"`. A "New conversation" button calls `startSession()`: after `endSession()`, the next call lists again and reopens the latest Conversation. A failed list is listed again on the next call; the hook then starts a new Conversation so that the End User can still write, and `onError` has reported the failure. An `aborted` resume (`startSession()` or `endSession()` won) is passed on, and the hook starts nothing. Do not decide from the rendered `isInitializing`: it can be one render late.

A `sendUserMessage()` made while the list runs waits for it. It then goes to the reopened Conversation, or to a new Conversation when the list was empty. When the list fails, the send rejects with the same error and creates no Conversation. After an `endSession()` during the list, or just after it, it rejects with `aborted`.

`resumeLatestConversation()` and `isInitializing` need `@usewisp/embed-react` 0.5.0 or later.

## Retention

Each Assistant has a retention time, in minutes: **Retention (minutes)** in the Console, `retentionMinutes` in the document. A Conversation is deleted once that time has passed since its last message.

- The minimum is 15 minutes, so that a page reload loses nothing.
- Reading or listing a Conversation does not extend it.
- A shorter retention applies to existing Conversations too.
- **To keep nothing**, delete the Conversation when the End User closes the panel: `deleteConversation(getID())`.
- Backups are kept 7 days: a deleted Conversation is gone from every backup within 7 days.

## Erase an End User from your backend

When a user deletes their account, delete their Conversations too. With an API key:

```ts
export async function eraseEndUser(server: ServerClient, assistantIDs: string[], endUserID: string): Promise<number> {
  let deleted = 0;
  for (const assistantID of assistantIDs) {
    const path = `/v1/assistants/${assistantID}/end-user-conversations/delete`;
    const { deletedCount } = await call<{ deletedCount: number }>(server, { method: "POST", path, body: { endUserID } }, 200);
    deleted += deletedCount;
  }
  return deleted;
}
```

Run it for each Assistant the user could reach. `call` is the small helper of the [backend API](api.md#calling-the-api) page.

- `…/end-user-conversations/search` with `{ endUserID }` lists that End User's Conversations: IDs, dates and message counts, never content.
- Add `conversationIDs` to the delete request to delete only some.
- Deleting an Assistant deletes all its Conversations.
- In `browserKey` mode, search and delete cover the Conversations of every browser of that End User.
- In `noBackend` mode, no backend names the End User, and both routes need the exact `bk_…` End User ID, which the SDK does not show. The End User deletes their Conversations in the page, and Retention deletes the rest: [Delete history](static-sites.md#delete-history).

## What stays after deletion

Only the usage records: token counts per Turn, with no content and no Conversation ID. They are needed for billing.
