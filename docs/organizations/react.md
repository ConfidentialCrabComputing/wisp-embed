---
description: "The React package: the provider, the useConversation hook, sessions, messages and streamed replies, and the rules the provider needs."
sidebar_label: "The React panel"
---

# The React panel

`@usewisp/embed-react` gives a provider and hooks. It ships no interface: you build the panel, the command bar or the button yourself. It works with React 18.3 and 19.

```sh
npm install @usewisp/embed-react @usewisp/embed-sdk @usewisp/embed-protocol
```

The packages have no root import. Import each name from its own path, as the examples do.

## The smallest panel

```tsx
export function AssistantPanel(props: { endUserID: string; assistantID: string }) {
  return (
    <ConversationProvider key={props.endUserID} serviceURL={serviceURL} assistantID={props.assistantID} getSessionToken={getSessionToken}>
      <Chat />
    </ConversationProvider>
  );
}

function Chat() {
  const { messages, reply, isReplying, startSession, sendUserMessage, getID } = useConversation();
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
    <section>
      {messages.map((message) => (
        <p key={message.key}>{message.text}</p>
      ))}
      {isReplying && <p>{reply}</p>}
      <form onSubmit={send}>
        <textarea value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button type="submit" disabled={isReplying || draft.length === 0}>
          Send
        </button>
      </form>
    </section>
  );
}
```

The [quick start](quick-start.md#5-add-the-panel-to-your-frontend) has the same code with its imports and `getSessionToken`.

## The provider

`ConversationProvider` from `@usewisp/embed-react/conversationProvider`:

| Prop | Meaning |
|---|---|
| `serviceURL` | `https://api.embed.usewisp.io` |
| `assistantID` | The Assistant of this environment |
| `getSessionToken` | An async function that asks your backend for a [Session Token](session-tokens.md) and returns the whole object |
| `onMessage` | Optional. Called with `{ message, role, turnID? }` for each message the End User sends and each completed answer |
| `onStatusChange` | Optional. Called with `{ status }` when the [status](statuses-and-errors.md) changes |
| `onError` | Optional. Called with `(message, context?)` when an operation fails |

Three rules:

- **Remount the provider when the signed-in user changes**: `key={endUserID}`. Nothing then carries over from one user to the next.
- **Keep it mounted while the user works.** Unmounting it closes the connection and stops a streaming reply.
- **Never pass `verification="off"` in production.** It skips the check of the service, and the SDK accepts it only on `localhost`.

## `useConversation()`

From `@usewisp/embed-react/useConversation`, inside the provider.

| State | Meaning |
|---|---|
| `messages` | The Conversation so far, ready to render |
| `reply` | The text of the answer that is streaming now |
| `isReplying` | `true` from a send until its answer ends |
| `status`, `retryAt`, `message`, `limitScope` | See [Statuses and errors](statuses-and-errors.md). `limitScope` is the [scope](usage-and-limits.md#when-a-limit-is-reached) of a `limit` status |
| `conversationID` | The open Conversation, or `undefined` |
| `capabilities` | What this Assistant accepts: message size, [images](images.md), [documents](documents.md), [dictation](dictation.md), and realtime dictation with its languages (`realtimeDictation`, `realtimeLanguages`) |

| Action | What it does |
|---|---|
| `startSession()` | Starts a new Conversation and returns its ID. It sends nothing: the first message creates the Conversation |
| `startSession({ conversationID })` | Reopens a stored Conversation and loads its messages |
| `sendUserMessage(text, { images?, documents? })` | Sends a message. Resolves with the Turn's outcome when the answer ends |
| `prepareDocument(file, name)` | Checks one document and uploads it before the message. Resolves with a prepared document. A file the checks refuse throws `InvalidDocument`, sets no `error` status and does not call `onError`. See [Documents](documents.md) |
| `removeDocument(document)` | Deletes a prepared document that no message took. A document the service no longer holds (sent or expired) counts as removed |
| `sendContextualUpdate(text)` | Tells the model what the End User is doing. See [Page context](page-context.md) |
| `listConversations({ cursor? })`, `deleteConversation(id)` | See [Conversation history](conversations.md) |
| `readImage(sequence, position)` | Reads one stored image |
| `endSession()` | Closes the open Conversation in the page. It stays stored |
| `getID()` | The open Conversation's ID, or an empty string |
| `startSideConversation({ contextualUpdates? })` | Starts another Conversation on the same connection and resolves with it. The open Conversation, `messages`, `onMessage` and `onError` do not see it. See [Side Conversations](#side-conversations) |

Start a session before the first send: `sendUserMessage`, `sendContextualUpdate` and `prepareDocument` throw without one.

## Side Conversations

Use a side Conversation for work that the open Conversation must not carry, such as reading a long document once. `startSideConversation()` starts it on the provider's connection: there is no second client, so no second handshake and no second check of the service.

It resolves with the [JavaScript SDK](javascript-sdk.md#the-client)'s `Conversation`: send with `sendMessage`, attach documents with `prepareDocument`. It waits for the provider's connection, and rejects with `aborted` after the provider unmounts.

- Its messages and replies are not in `messages`, and its outcomes and failures do not call `onMessage` or `onError`.
- `status` and `onStatusChange` follow the shared connection, so a side Turn that meets a [limit](usage-and-limits.md) or an unavailable service changes them too.
- Its Turns count toward the End User's usage and concurrent-Turn limits like any other Turn.
- It runs the provider's [Client Tools](client-tools.md). A handler cannot tell a side Turn from a Turn of the open Conversation.
- When the provider opens a new connection (remount, or a different `serviceURL`, `assistantID`, `fetch` or `verification`), the side Conversation stops: `sendMessage` and `delete()` end with `aborted`. Start a new one. A side Conversation stored before the change stays until the Assistant's retention removes it, or until you delete it with `deleteConversation(side.conversationID)`.

The first upload or message stores the side Conversation like any other. When you no longer need it and its own calls have settled, call `side.delete()`. It waits for the send and the uploads that run, deletes the side Conversation from the service, and drops its documents from the page. It resolves when nothing stored the side Conversation. A failed deletion rejects, sets no `error` status and calls no `onError`; call `side.delete()` again to retry. From the call of `delete()`, even when it fails, the side Conversation refuses messages, new documents and Contextual Updates with `aborted`. A message or upload that you cancel with its signal ends at once, but its request can still reach the service after the deletion and store the side Conversation again: to be sure that it is gone, let them end without cancelling them. The example below ignores a failed deletion, so that it does not hide the outcome of the Turn. A side Conversation that you do not delete stays in the End User's history until the Assistant's retention removes it.

```tsx
export function useSideReading() {
  const { startSideConversation } = useConversationControls();
  return async (file: File): Promise<string> => {
    const side = await startSideConversation();
    try {
      const document = await side.prepareDocument(file, file.name);
      const outcome = await side.sendMessage("List the amounts in this document.", { documents: [document] });
      if (outcome.status !== "completed") {
        throw new Error(`The Turn ended ${outcome.status}`);
      }
      return outcome.text;
    } finally {
      await side.delete().catch(() => undefined);
    }
  };
}
```

## Messages

Each item of `messages` has a stable `key` and a `role`:

| `role` | Fields | What it is |
|---|---|---|
| `"user"` | `text`, `images`, `documents` | A message of the End User. `documents` holds the description of each attached document |
| `"assistant"` | `text`, `failure?`, `failureDetail?` | An answer. A failed Turn keeps the text streamed before the failure, with `failure` set to its reason and, for `modelFailed`, `failureDetail` set to [its detail](statuses-and-errors.md#why-the-model-failed) |
| `"tools"` | `text`, `calls`, `outstanding` | A round of Client Tool calls, with each call's name, arguments and outcome. See [Client Tools](client-tools.md#show-the-calls) |

While an answer streams, show `reply` after the messages. When it ends, the answer is in `messages` and `reply` is empty.

`sendUserMessage` resolves with one of three outcomes:

| Outcome | Meaning |
|---|---|
| `{ status: "completed", text }` | The answer |
| `{ status: "failed", reason, detail?, partialText?, cause? }` | The Turn failed. See [the reasons](statuses-and-errors.md#when-a-turn-fails) and [the details](statuses-and-errors.md#why-the-model-failed). `cause` is set on an `unauthenticated` that `getSessionToken` caused |
| `{ status: "limit", scope, retryAt }` | A [limit](usage-and-limits.md) was reached |

## Render replies safely

Replies are Markdown, and the package does not render them. Show them as plain text, or render the Markdown **without raw HTML and without loading images or anything else from outside your own origins**. Links stay links that the user clicks. The reason is in the [integration requirements](integration-requirements.md#5-render-replies-without-raw-html-or-outside-resources).

## Smaller hooks

- `useConversationStatus()` from `@usewisp/embed-react/useConversationStatus`: only `{ status, message?, retryAt?, limitScope? }`. A component that shows a banner re-renders only when the status changes.
- `useConversationControls()` from `@usewisp/embed-react/useConversationControls`: only the actions, which never change.
- `useConversationClientTool(name, handler)`: see [Client Tools](client-tools.md).
- `useDictation()`: see [Dictation](dictation.md).

## Develop locally

Serve your page on `localhost` and use the real service: add your local origin, such as `http://localhost:3000`, to the allowed origins of your staging Assistant.

## Coming from `@elevenlabs/react`

Names and shapes follow `@elevenlabs/react` where the idea is the same: `ConversationProvider`, `useConversation`, `startSession`, `sendUserMessage`, `sendContextualUpdate`, `useConversationClientTool`. The difference is that Wisp Embed is turn-based text, not a voice session: nothing runs between messages, and `messages`, `reply` and the history are kept for you.
