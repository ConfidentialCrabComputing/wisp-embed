---
description: "Use Wisp Embed without React: the framework-free client for Vue, Svelte, Angular or plain JavaScript."
sidebar_label: "Without React"
---

# Without React

`@usewisp/embed-sdk` is the framework-free client that the React package is built on. Use it from Vue, Svelte, Angular or plain JavaScript. Everything in the other guides applies: only the calls have other names.

```sh
npm install @usewisp/embed-sdk @usewisp/embed-protocol
```

## One question, one answer

```ts
export async function askOnce(assistantID: string, question: string, lookUpOrder: (orderID: string, signal: AbortSignal) => Promise<unknown>): Promise<string> {
  const client = createAssistantClient({ serviceURL, assistantID, getSessionToken });
  client.registerTool("lookUpOrder", async (args, { signal }) => lookUpOrder(String(args.orderID), signal));
  try {
    const conversation = client.startConversation();
    const outcome = await conversation.sendMessage(question, {
      onEvent: (event) => {
        if (event.kind === "text.delta") {
          console.log(event.text);
        }
      },
    });
    if (outcome.status !== "completed") {
      throw new Error(`The Turn ended ${outcome.status}`);
    }
    return outcome.text;
  } finally {
    client.close();
  }
}
```

`createAssistantClient` comes from `@usewisp/embed-sdk/client`. `getSessionToken` is the same function as in the [quick start](quick-start.md#5-add-the-panel-to-your-frontend). In a real page, create one client per signed-in user and keep it while the page is open.

## The client

| Call | What it does | In React |
|---|---|---|
| `createAssistantClient({ serviceURL, assistantID, getSessionToken })` | One client for one End User | `ConversationProvider` |
| `client.startConversation({ contextualUpdates? })` | A new Conversation. It sends nothing | `startSession()`, or `startSideConversation()` for a [side Conversation](react.md#side-conversations) on the provider's client |
| `client.openConversation(id)` | A stored Conversation | `startSession({ conversationID })` |
| `conversation.sendMessage(text, { images?, documents?, onEvent?, signal? })` | Sends a message and resolves with the outcome. `onEvent` gets `text.delta` events while the answer streams, then the end of the Turn with its [timings](#timings-of-a-turn) | `sendUserMessage` |
| `conversation.prepareDocument(file, name, signal?)` | Checks one document, uploads it before the message and resolves with a prepared document. See [Documents](documents.md) | `prepareDocument` |
| `conversation.removeDocument(document, signal?)` | Deletes a prepared document that no message took | `removeDocument` |
| `conversation.addContextualUpdate(text)` | [Page context](page-context.md) | `sendContextualUpdate` |
| `conversation.read()` | The stored Conversation with its entries | `messages` |
| `conversation.readImage(sequence, position)` | One stored image | `readImage` |
| `conversation.delete(signal?)` | Waits for the send and the uploads that run, deletes this Conversation and drops its documents from the page. It resolves when nothing stored the Conversation. From its call, even when it fails, the handle refuses messages, new documents and Contextual Updates; call it again to retry. A message or upload that you cancel with its signal ends at once, but its request can still reach the service after the deletion and store the Conversation again: to be sure that the Conversation is gone, let them end without cancelling them. `client.deleteConversation(id)` does not wait for document work | `side.delete()` for a [side Conversation](react.md#side-conversations) |
| `client.listConversations({ cursor? })`, `client.deleteConversation(id)` | [History](conversations.md) | The same names |
| `client.registerTool(name, handler)`, `client.unregisterTool(name)` | [Client Tools](client-tools.md) | `useConversationClientTool` |
| `client.capabilities()` | What the Assistant accepts | `capabilities` |
| `client.dictation` | `start()` or `start({ language, roomBytes })`, `stop()`, `cancel()`, `getSnapshot()`, `subscribe(listener)`: [Dictation](dictation.md) | `useDictation` |
| `client.getStatus()`, `client.subscribeStatus(listener)` | The state of the connection | `status` |
| `client.close()` | Closes the connection | Unmounting the provider |

## Documents

A document goes to the service before its message:

1. `conversation.prepareDocument(file, name)` reads `client.capabilities()`, checks the file and uploads it. It resolves with a prepared document: `{ conversationID, file, documentID, description, sent }`. `description.readable` is `false` when the service could not read any text.
2. `conversation.removeDocument(document)` deletes it when the user takes it off the message.
3. `conversation.sendMessage(text, { documents })` sends the message with the prepared documents. Once the service starts the message's Turn, which is when it takes the documents, each document's `sent` is `true`. To send the same file with another message, prepare it again.

`client.capabilities()` gives `documents: { mediaTypes, maxDocumentBytes, maxDocumentsPerMessage }`. When `documents` is missing or `maxDocumentsPerMessage` is 0, the Assistant accepts no document.

A file that the checks refuse throws `InvalidDocument` (from `@usewisp/embed-sdk/messageDocuments`) before anything is sent. Its `reason` is `documentsNotAccepted`, `documentTooLarge`, `documentNameNotAllowed`, `unsupportedDocument`, `legacyOffice`, `protectedOffice` or `tooManyDocuments` (the Conversation already holds `maxDocumentsPerMessage` documents that are prepared or uploading and not sent or removed). `sendMessage` throws `documentOfAnotherConversation` for a document prepared in another Conversation.

The service deletes a document that no message took after 15 minutes. When the message then gets 404 `documentNotFound`, `sendMessage` uploads every document of the message again under a new ID and sends the message once more. When an upload again fails, `sendMessage` resolves a `failed` outcome with that upload's reason and any code, and the documents keep their IDs. [Documents](documents.md) has the refusal codes and what the model reads.

## What you do yourself

The React package keeps the list of messages, the streaming reply and the status for you. With the plain client, you keep them:

- Build your message list from `onEvent` while a Turn runs, and from `conversation.read()` when you reopen a Conversation.
- Create a new client when the signed-in user changes, and close the old one.
- Send one message at a time per Conversation. A second one waits for the first answer.

The outcomes, the failure reasons and the statuses are the same as in [Statuses and errors](statuses-and-errors.md). The connection status of the client is `ok`, `limit`, `unavailable` or `attestationFailed`.

## Timings of a Turn

When a model call answered the Turn, its `turn.completed` event, and the `turn.toolResultsRequired` event of each tool round, carry `timings`:

| Field | Meaning |
| --- | --- |
| `providerID` | The provider that answered, for example `tinfoil`. |
| `waitMs` | The time from the service reserving the Turn to the request sent to the provider that answered. It includes storing the message, the lookup of your Organization, the Knowledge Base search, a provider that failed before it, and a first request that the provider refused as too long. |
| `firstTokenMs` | The time from that request to the first reasoning, text or tool call. Absent when the answer has none of them. |
| `outputTokensPerSecond` | The output tokens that the provider reported, divided by the time from the first token to the last one. Absent when that time is under 100 ms, for example when a tool call arrives in one piece. It is an estimate, and it comes out high when the answer arrives in few pieces, or when the model reasons without streaming its reasoning. |

Only `onEvent` of the JavaScript SDK gets the timings: the React package does not expose them. The service does not store these values or write them to its logs. A failed Turn has no `timings`. An older service sends none.
