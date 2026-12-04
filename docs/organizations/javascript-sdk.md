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
| `client.startConversation({ contextualUpdates? })` | A new Conversation. It sends nothing | `startSession()` |
| `client.openConversation(id)` | A stored Conversation | `startSession({ conversationID })` |
| `conversation.sendMessage(text, { images?, onEvent?, signal? })` | Sends a message and resolves with the outcome. `onEvent` gets `text.delta` events while the answer streams | `sendUserMessage` |
| `conversation.addContextualUpdate(text)` | [Page context](page-context.md) | `sendContextualUpdate` |
| `conversation.read()` | The stored Conversation with its entries | `messages` |
| `conversation.readImage(sequence, position)` | One stored image | `readImage` |
| `client.listConversations({ cursor? })`, `client.deleteConversation(id)` | [History](conversations.md) | The same names |
| `client.registerTool(name, handler)`, `client.unregisterTool(name)` | [Client Tools](client-tools.md) | `useConversationClientTool` |
| `client.capabilities()` | What the Assistant accepts | `capabilities` |
| `client.dictation` | `start()`, `stop()`, `cancel()`, `getSnapshot()`, `subscribe(listener)`: [Dictation](dictation.md) | `useDictation` |
| `client.getStatus()`, `client.subscribeStatus(listener)` | The state of the connection | `status` |
| `client.close()` | Closes the connection | Unmounting the provider |

## What you do yourself

The React package keeps the list of messages, the streaming reply and the status for you. With the plain client, you keep them:

- Build your message list from `onEvent` while a Turn runs, and from `conversation.read()` when you reopen a Conversation.
- Create a new client when the signed-in user changes, and close the old one.
- Send one message at a time per Conversation. A second one waits for the first answer.

The outcomes, the failure reasons and the statuses are the same as in [Statuses and errors](statuses-and-errors.md). The connection status of the client is `ok`, `limit`, `unavailable` or `attestationFailed`.
