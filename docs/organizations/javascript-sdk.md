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

`createAssistantClient` comes from `@usewisp/embed-sdk/client`. `getSessionToken` is the same function as in the [quick start](quick-start.md#5-add-the-panel-to-your-frontend). In a real page, create one client per signed-in End User and keep it while the page is open. When your backend has nobody, or another End User, signed in, `getSessionToken` can throw a `SessionTokenSourceError` from the same module, from 0.5.0, with the `kind` `signedOut` or `endUserChanged`. The request that asked for the token then fails `unauthenticated`, and its `cause` holds the error. Close that client: see [Follow the signed-in End User](react.md#follow-the-signed-in-end-user).

## The client

| Call | What it does | In React |
|---|---|---|
| `createAssistantClient({ serviceURL, assistantID, getSessionToken })` | One client for one End User | `ConversationProvider` |
| `client.startConversation({ contextualUpdates? })` | A new Conversation. It sends nothing | `startSession()`, or `startSideConversation()` for a [side Conversation](react.md#side-conversations) on the provider's client |
| `client.openConversation(id)` | A stored Conversation | `startSession({ conversationID })` |
| `conversation.sendMessage(text, { images?, documents?, onEvent?, signal? })` | Sends a message and resolves with the outcome. `onEvent` gets `text.delta` events while the answer streams, then the end of the Turn with its [timings](#timings-of-a-turn) | `sendUserMessage` |
| `conversation.trySendMessage(text, options?)` | Sends like `sendMessage`, or resolves `{ status: "busy" }` at once and sends nothing while a message of this client for this Conversation is on its way or `read()` closes a stale round, from the moment the close starts. See [Refuse a send while a reply runs](client-tools.md#refuse-a-send-while-a-reply-runs) | `trySendUserMessage` |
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

## Client options

`createAssistantClient` takes these options:

| Option | Meaning |
|---|---|
| `serviceURL` | `https://api.embed.usewisp.io` |
| `assistantID` | The Assistant of this environment |
| `getSessionToken` | An async function that asks your backend for a [Session Token](session-tokens.md) and returns the whole object. Leave it out only for an [Assistant without a backend](static-sites.md) (`noBackend`) |
| `browserKey` | Optional, `true` only. With `getSessionToken`, for an Assistant in `browserKey` mode: the client also proves the Browser Key of this browser |
| `browserKeyScope` | Optional. Selects a Browser Key of its own in this browser, for example one per wallet. Only without `getSessionToken`, or with `browserKey` |
| `browserKeyStore` | Optional. Where the client keeps the Browser Key. The default is `defaultKeyStore()` |
| `onBrowserKeyStorageUnavailable` | Optional. Called once per client when the browser did not keep the Browser Key in time |
| `fetch` | Optional. The `fetch` function of the client |
| `verification` | Optional. `"off"` skips the check of the service, on `localhost`, `127.0.0.1` or `[::1]` only. Never in production |

The Browser Key options need the packages at 0.5.0 or later. An older SDK on an Assistant in `browserKey` mode gets 401 `browserKeyRequired`. The [access modes](static-sites.md#choose-an-access-mode) page tells you which mode your Assistant uses.

### Without a backend

For an Assistant in `noBackend` mode, create the client without `getSessionToken`:

```ts
export function createPublicClient(assistantID: string, onStorageUnavailable: () => void): AssistantClient {
  return createAssistantClient({ serviceURL, assistantID, onBrowserKeyStorageUnavailable: onStorageUnavailable });
}
```

- The client keeps a non-extractable P-256 Browser Key in IndexedDB, in the database `wisp-embed`. The key is for the origin of the page, the service and the Assistant. The End User finds their Conversations again after a reload, in another tab or after a browser restart.
- The client gets its Session Token from the public route of the service, through the encrypted channel, when a request needs one. It never mints on a timer. It proves the key on each channel it sends on.
- The clients of the page share the key through the same store instance. Tabs that open at the same time use the first key that the store keeps.
- Every script of the origin can use the stored key and read that history, also later. Keep third-party scripts off the page.
- When IndexedDB is missing, blocked or fails, or does not answer a store call within 5 seconds, the client uses a key in memory for the whole visit. It never changes keys during a visit and never replaces a stored key. The next page load tries the storage again. `onBrowserKeyStorageUnavailable` runs once, when the client first uses such a key, so the page can tell the End User that this visit's Conversations may not come back after a reload. When the store keeps the key after the wait, the call was a false alarm, and the history comes back after a reload.
- `browserKeyScope` selects a key of its own, for example `eip155:1:0xabc…` for one wallet on one chain. Give the same value for the same wallet each time: the client compares it as it is. No scope is the default key, which no scope sees. The scope stays in the browser and is not authentication: anyone with the same browser profile can select any scope and read its history.

[The Browser Key](static-sites.md#the-browser-key) explains when the browser clears this storage, and [one history per wallet](static-sites.md#one-history-per-wallet) explains the wallet scope.

### With a backend and a Browser Key

For an Assistant in `browserKey` mode, give `getSessionToken` and `browserKey: true`:

```ts
export function createBrowserBoundClient(assistantID: string): AssistantClient {
  return createAssistantClient({ serviceURL, assistantID, getSessionToken, browserKey: true });
}
```

Your backend mints the Session Token as for `endUser`. The client keeps a Browser Key as above and proves it on every request, so a Conversation opens only for this End User in the browser that created it. `browserKeyScope`, `browserKeyStore` and `onBrowserKeyStorageUnavailable` work as without a backend. Another browser or profile, or cleared site storage, starts an empty history. Without `browserKey: true`, every request to such an Assistant gets 401 `browserKeyRequired`. See [One history per browser](session-tokens.md#one-history-per-browser).

### Your own key store

`@usewisp/embed-sdk/browserKeyStore` exports `createMemoryKeyStore()`, `createIndexedDBKeyStore()`, `defaultKeyStore()` and the `BrowserKeyStore` type. `defaultKeyStore()` is the one store of the page: IndexedDB when the page can read it. Otherwise it is a store that fails, so the visit uses a key in memory and reports it. A store that you write yourself must:

- answer in bounded time;
- return only key pairs that sign;
- keep the first pair of a slot, and return the pair that it keeps from `keepFirst`, atomically across tabs;
- be one instance for the page. Clients share a key only through the same store instance.

There is no call that deletes or replaces a stored Browser Key.

### Options that the client refuses

`createAssistantClient` throws at once for an invalid combination:

| Options | Error |
|---|---|
| `browserKey` with a value other than `true` | `TypeError` |
| `browserKey` without `getSessionToken`. A client without `getSessionToken` already uses a Browser Key | `TypeError` |
| `browserKeyScope` with `getSessionToken` and without `browserKey` | `TypeError` |
| `browserKeyScope` that is not a string | `TypeError` |
| `browserKeyScope` that is empty, or that holds a lone UTF-16 surrogate | `RangeError` |

### Session Token refusals and retry times

Without a backend, the client gets its Session Token from the service. A mint that the service refuses becomes the outcome of the request that needed the token. `sendMessage` resolves `{ status: "failed", reason: "refused", endedBy: "service", httpStatus, code, retryAt? }`, and the other calls reject with a `RequestFailed` (from `@usewisp/embed-sdk/transport`) that has the same fields.

| Refusal | What the client does |
|---|---|
| 409 `sessionTokenRequired` | The Assistant has a backend: create the client with `getSessionToken`. The client keeps this refusal for its whole life and does not mint again |
| 429 `sessionTokensBusy`, with `retryAt` | Until `retryAt`, the client gives the same refusal to each request that needs a token, and sends no new mint. After `retryAt`, the next request mints again |
| 403 `publicAccessOff`, `originNotAllowed` or `organizationPendingApproval` | The outcome of the request. See [Statuses and errors](statuses-and-errors.md#refusal-codes) |

A mint that the channel could not carry keeps its channel outcome, such as `busy` or `channelFailed`, and its `retryAt` when the service gave one.

The client renews its token two minutes before the token expires, counted from when it received the token. When a renewal fails, the client keeps the current token until ten seconds before its expiry. It tries the next renewal 30 seconds later, and never before `retryAt`. The request goes out with the current token. Only when the current token is too old does the refusal become the outcome of the request.

So after a [suspension of public access](static-sites.md#suspend-public-access), the page can still list, read and delete its Conversations, and stop a running Turn, while its token lasts: at most 15 minutes. A new Turn, an upload and a dictation get 403 `publicAccessOff` at once. So does a Contextual Update on a Conversation that has a message; on a new Conversation the client keeps the update until the first send, which gets the refusal.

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
- Send one message at a time per Conversation. A second one waits for the first answer, and stops its Client Tool round. `trySendMessage` refuses it instead.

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
