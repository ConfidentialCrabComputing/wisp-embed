---
description: "Put an Assistant on a static site: choose an access mode, set up a public Assistant, keep a Browser Key, and cap what visitors spend."
sidebar_label: "Without a backend"
---

# Without a backend

A static site has no backend to mint Session Tokens. A public Assistant, in `noBackend` mode, lets the page mint its own Session Tokens with a Browser Key that the browser keeps. This page shows when to use this mode, how to set it up, and what it does not protect.

## Choose an access mode

Each Assistant has an access mode. You set it when you create the Assistant, and you cannot change it later: a replacement that names another mode gets 409 `accessModeImmutable`.

| Mode | Who mints the Session Token | Who holds a history | Prompt Variables and usage groups | What an API key alone can do |
|---|---|---|---|---|
| `endUser`, the default | Your backend, with an API key | The End User ID that your backend names | Supported | No route returns content. But the key can mint a Session Token for any End User ID and read as that End User |
| `browserKey` | Your backend, with an API key | The End User ID, and the Browser Key of the browser that created the Conversation | Supported. A required usage group still applies | Metadata search and erasure cover every Browser Key of the End User. A token that the key mints with a new Browser Key opens nothing created in another browser |
| `noBackend` | The page, through the public route, with its Browser Key | An End User ID that the service derives from the Browser Key (`bk_…`) | Neither | The backend's mint is refused with 409 `noBackendAssistant`. Metadata search needs the exact derived ID, and no route lists the visitors |

- **Pick `endUser`** when your End Users sign in to your product and their history must follow them on every device.
- **Pick `browserKey`** when your End Users sign in, and a Conversation must open only in the browser that created it, even with a new token for the same End User. [One history per browser](session-tokens.md#one-history-per-browser) shows the integration.
- **Pick `noBackend`** when the site has no backend, such as a static dapp. Anyone on an allowed origin can use the Assistant, and every visitor shares its budgets. The rest of this page is about this mode.

In the Console, a new Assistant asks **Who is it for?**, with the tiles _Visitors of a website_, _People who sign in to your product_ and _People who sign in, one history per browser_. A public Assistant is for _Visitors of a website_.

## The public Assistant

A public Assistant is an Assistant with `access: "noBackend"`. Create it in the Console or with the [backend API](api.md). The static page cannot create it. Its [document](assistant-document.md) needs:

| Field | Rule |
|---|---|
| `access` | `"noBackend"`, set at creation |
| `publicAccess` | Required, `true` or `false`. The Console and `embed-server create-assistant` create the Assistant with `false`, so that you review it before you turn it on |
| `allowedOrigins` | At least one origin: the site's origin, written as the browser sends it |
| `prompt.variables` | Empty. No backend fills Prompt Variables |
| `limits.tokensPerDay`, `limits.tokensPerMonth` | Required. 1 to 10^12 tokens for the whole Assistant |
| `limits.concurrentTurns` | Required. 1 to 10,000 Turns at once on the whole Assistant |
| `limits.attachmentBytesPerDay` | Required when the Assistant takes images or documents. 1 byte to 10 GiB each UTC day |
| `limits.concurrentDocumentReads` | Required when the Assistant takes documents. 1 to 5 reads at once |
| `limits.dictationSecondsPerDay` | Required when dictation is on. 1 to 86,400 seconds each UTC day |

`imagesPerMessage` and `documentsPerMessage` are 5 by default. For a text-only Assistant, set both to 0 and turn `dictation` off. Otherwise the service asks for the attachment and dictation caps.

`tokensPerEndUserPerDay` and `concurrentTurnsPerEndUser` stay required, as on every Assistant. [Shared budgets](#shared-budgets) tells why they do not bound the cost here.

**Treat the prompt and the Knowledge Base as readable by any visitor.** No route gives them to the page. But the model can repeat its prompt, and the Knowledge Base passages that a question brings to it. Put in them only what you can publish.

**Client Tools run in the page, with the rights of the page.** The service checks the arguments of each call against the tool's JSON Schema. Wisp does not run the handler and does not check your business permissions. When a handler calls an API of your Organization, that API must check its own permissions, as for any public caller. The [dapp example](#the-dapp-example) reads only public wallet data, so it needs no permission.

## The page

The page needs only the service URL and the ID of the public Assistant. Both are public values. The page holds no API key and has no Session Token route.

With the [JavaScript SDK](javascript-sdk.md), create the client without `getSessionToken`. Start one Conversation with `client.startConversation()` and pass it to `ask` for each question, so that the model keeps the context:

```ts
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import type { Conversation } from "@usewisp/embed-sdk/conversation";
import { RequestFailed } from "@usewisp/embed-sdk/transport";

const serviceURL = "https://api.embed.usewisp.io";
const assistantID = "<public Assistant ID>";

export function walletScope(chainID: number, address: string): string {
  return `eip155:${chainID}:${address.toLowerCase()}`;
}

export function createPageClient(warnStorageUnavailable: () => void, scope?: string): AssistantClient {
  return createAssistantClient({ serviceURL, assistantID, browserKeyScope: scope, onBrowserKeyStorageUnavailable: warnStorageUnavailable });
}

export async function ask(conversation: Conversation, text: string): Promise<string> {
  const outcome = await conversation.sendMessage(text);
  if (outcome.status === "completed") {
    return outcome.text;
  }
  if (outcome.status === "limit" && (outcome.scope === "organizationMonth" || outcome.scope.startsWith("assistant"))) {
    return `The shared budget is used up for every visitor. Ask again after ${new Date(outcome.retryAt).toLocaleString()}.`;
  }
  if (outcome.status === "limit") {
    return `You reached a limit. Ask again after ${new Date(outcome.retryAt).toLocaleString()}.`;
  }
  if (outcome.retryAt) {
    return `The message failed: ${outcome.code ?? outcome.reason}. Ask again after ${new Date(outcome.retryAt).toLocaleString()}.`;
  }
  return `The message failed: ${outcome.code ?? outcome.reason}.`;
}
```

With [React](react.md), render `ConversationProvider` without `getSessionToken`. `ConversationPanel`, further down in the same example file, is a panel as on the React page:

```tsx
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { useConversation } from "@usewisp/embed-react/useConversation";
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";
import { InvalidMessage } from "@usewisp/embed-sdk/messageImages";
import { RequestFailed } from "@usewisp/embed-sdk/transport";

const serviceURL = "https://api.embed.usewisp.io";
const assistantID = "<public Assistant ID>";

export interface ConnectedWallet {
  chainID: number;
  address: string;
}

export function StaticSitePanel(props: { wallet: ConnectedWallet | undefined }) {
  const [unkeptScope, setUnkeptScope] = useState<string>();
  if (!props.wallet) {
    return <p>Connect a wallet to see its Conversations.</p>;
  }
  const walletScope = `eip155:${props.wallet.chainID}:${props.wallet.address.toLowerCase()}`;
  return (
    <section>
      {unkeptScope === walletScope && <p role="status">This browser did not keep this wallet's key. The Conversations of this visit may not come back after a reload.</p>}
      <ConversationProvider serviceURL={serviceURL} assistantID={assistantID} browserKeyScope={walletScope} onBrowserKeyStorageUnavailable={() => setUnkeptScope(walletScope)}>
        <ConversationPanel />
      </ConversationProvider>
    </section>
  );
}
```

- **The mode follows `getSessionToken`.** A client created without it is in this mode, and so is a provider rendered without it, even for one render. On a site with a backend, render no provider until the token source is ready: the service refuses the public mint of an Assistant with a backend with 409 `sessionTokenRequired`.
- **Find the history again.** After a reload, list the Conversations of the key and open one: with the SDK, `client.listConversations()` and `client.openConversation(conversationID)`; with React, `listConversations()` and `startSession({ conversationID })`, as `ConversationPanel` does with the latest one.
- **Minting.** The client mints its Session Token through the public route when a request needs one, and renews it before it expires. A refused mint is the outcome of the request that needed it: 403 `publicAccessOff`, `originNotAllowed` or `organizationPendingApproval`, or 429 `sessionTokensBusy` with `retryAt`.
- **Supported versions.** The Browser Key modes need `@usewisp/embed-protocol`, `@usewisp/embed-sdk`, `@usewisp/embed-react` and `@usewisp/embed-server` 0.5.0 or later. An older SDK on a `browserKey` Assistant gets 401 `browserKeyRequired`.

## The Browser Key

The SDK makes a non-extractable P-256 signing key in the browser, and signs a proof with it on every request. The service derives the End User ID from the public key, so the same key is the same End User on every visit. Another key is another End User.

- **Where it lives.** The SDK keeps the key in IndexedDB of the page's origin. The slot of a key is the page origin, the service origin, the Assistant ID and an optional scope. A change of any of them selects another key, and so another history. The clients and tabs of the page share the key.
- **Who can use it.** Every script of the page's origin can use the stored key and read the history: now, at any later time, and the Conversations of earlier visits too. Keep third-party scripts off the page.
- **Shared browser profiles.** The key belongs to a browser profile, not to a person. Anyone who uses the same profile and opens the site reads its Conversations. Tell your End Users so, for shared computers.
- **When storage refuses the key.** When IndexedDB is missing, blocked, fails, or does not answer a store call within 5 seconds, the client uses a key in memory for the whole visit. On a first visit a slow read and a slow write can each wait 5 seconds, so the fallback can take about 10 seconds. It calls `onBrowserKeyStorageUnavailable` once, so that the page can tell the End User that the Conversations of this visit may not come back after a reload. This can be a false alarm: a write that commits after the 5 seconds keeps the key, and the history comes back after a reload. The client never replaces a stored key, and the next page load tries storage again.
- **When the browser clears it.** The browser can clear or split the storage on its own, and each case starts a new history. Safari deletes it after seven days of browser use without a visit to the site. Storage pressure can evict it. A cross-site iframe gets separate storage for each top-level site. Cleared site data, another browser and another profile also start a new history.
- **No rotation.** No SDK operation deletes or rotates a stored key.
- **When the key is lost.** The End User gets a new, empty history. The old history stays on the service until Retention or a deletion removes it, and nobody can open it without the key.

## One history per wallet

A dapp can give each wallet its own history in the same browser. Give `browserKeyScope` the chain and the lowercase address, `eip155:<chainID>:<lowercase address>`, as `walletScope` does above.

- Give the same value for the same wallet each time. The SDK compares the value as it is.
- The scope stays in the page, and the client never sends it. IndexedDB keeps its SHA-256 digest without a salt, so a person with the browser profile who knows an address can tell whether that scope was used there.
- When the wallet disconnects, render no provider. Without a scope, the client uses the default key: a history of its own that belongs to no wallet.
- The client refuses an empty scope. Render no provider rather than `browserKeyScope={address ?? ""}`.

**A scope is not proof of wallet ownership.**

- Possession of a Browser Key proves only control of that key. It does not prove that the visitor owns a wallet.
- A wallet address is public. Anyone can give it, so it cannot authenticate an End User.
- Anyone who uses the same browser profile, and any script of the origin, can select any address and read the history of its scope.
- The client asks for no wallet signature, and this mode does not check wallet ownership.

## Shared budgets

Every visitor of a public Assistant shares its caps. Set them in the Assistant's `limits`, or in its **Settings** in the Console: _Tokens per day_, _Tokens per month_, _Answers at the same time_, _Files per day_, _Documents read at the same time_ and _Speech per day_.

The per-End-User limits still apply to each Browser Key. But a visitor who makes a new key is a new End User, with fresh per-End-User limits. So the caps of the whole Assistant are the cost boundary of a public Assistant.

| Refusal | What it means | When to try again |
|---|---|---|
| Turn `limit`, scope `assistantDay` | The Assistant used its `tokensPerDay` of the UTC day | `retryAt`: the next UTC midnight, or earlier when running Turns free enough tokens |
| Turn `limit`, scope `assistantMonth` | The Assistant used its `tokensPerMonth` of the UTC month | `retryAt`: the start of the next UTC month, or earlier when running Turns free enough tokens |
| Turn `limit`, scope `assistantConcurrentTurns` | All the `concurrentTurns` of the Assistant are running | `retryAt`, five seconds later |
| 409 `turnExceedsAssistantBudget` | The hold of one Turn is larger than the whole `tokensPerDay` or `tokensPerMonth`, so it can never fit | Never. Raise the cap |
| 429 `attachmentBudgetExhausted` | The `attachmentBytesPerDay` of the UTC day are used | `retryAt`, the next UTC midnight. The same text without the attachment can go at once |
| 409 `attachmentExceedsAssistantBudget` | One upload, or the images of one message, are larger than the whole `attachmentBytesPerDay` | Never |
| 429 `assistantDocumentReaderBusy` | All the `concurrentDocumentReads` of the Assistant are taken | `Retry-After: 5`. The SDK sends the upload again by itself |
| 429 `dictationBudgetExhausted` | The `dictationSecondsPerDay` of the UTC day are used. Text still works | `retryAt`, the next UTC midnight |
| 409 `dictationExceedsAssistantBudget` | One clip is longer than the whole `dictationSecondsPerDay` | Never |
| 429 `sessionTokensBusy` | The public route minted too many Session Tokens | `retryAt`, from `Retry-After`. The client mints again only after it |

A Turn limit is the `{ status: "limit", scope, retryAt }` outcome of the send: keep Send off until `retryAt`. The other refusals of a send or an upload are failed outcomes with `httpStatus`, `code` and, when the service gives one, `retryAt`. The two dictation refusals come back in the dictation `result` instead, as `{ kind: "refused", reason, retryAt }`: see [Daily allowance](dictation.md#daily-allowance). Each 429 also carries `Retry-After`. An attachment refusal is not a Turn limit: keep Send on, and tell the End User to send the text without the attachment.

**Account for uploads and dictation.** The attachment budget counts the bytes of each document upload that the service reads, and the images of each admitted message. After `documentNotFound`, the SDK uploads every document of the message again, and the service charges them again. The dictation allowance counts the whole seconds of audio that clips and realtime dictations transcribe. One Browser Key can take the whole day's allowance: dictation is then refused for every visitor until UTC midnight.

**Monitor the budgets.**

- `GET /v1/usage`, and the _Assistant caps_ table of the Console's **Usage** screen, show the token budgets of each capped Assistant for the day and the month, and its concurrent Turns now. See [Read your usage](usage-and-limits.md#read-your-usage).
- The capabilities show the configured maxima (`maxAttachmentBytesPerDay`, `documents.maxConcurrentReads`, `maxDictationSecondsPerDay`), not what is left of them.
- No endpoint shows the attachment bytes used or the document reads in progress.
- Usage reports show the billed `dictatedSeconds`, not what is left of the day.
- The service counts concurrent Turns and document reads in the memory of one service instance.

## Suspend public access

Only a `noBackend` Assistant has public access. Turn it off to stop new spending at once, for example during abuse.

| Where | Suspend | Turn on again |
|---|---|---|
| Console | _Pause it_ in the **Install** tab of the Assistant | _Turn it on_, in the same place |
| `embed-server` | `suspend-assistant <assistantID>` | `restore-assistant <assistantID>`, which refuses `--yes` |
| API | `PUT /v1/assistants/{assistantID}/public-access` with `{ "publicAccess": false }` | The same route with `{ "publicAccess": true }` |

The route changes only `publicAccess`. It checks the rules of a public Assistant only to turn access on, and answers 400 `invalidRequest` for an Assistant with a backend.

- **What stops at once.** No page gets a new Session Token. A new Turn, a Contextual Update, a document upload, a dictation and the start of a realtime dictation get 403 `publicAccessOff`. A Contextual Update on a Conversation that has no message yet waits in the client: the request that later sends it gets the refusal, so a queued update does not show that public access is on. A live realtime dictation ends when the service sees the change.
- **What continues for up to 15 minutes.** The service does not revoke the Session Tokens it minted. Until they expire, at most 15 minutes later, a page still lists, reads and deletes its Conversations, reads their images and the capabilities, stops a running Turn and ends a realtime dictation. A Turn that the service already admitted runs to its end.

## What allowed origins do not stop

`allowedOrigins` stops the pages of other sites in honest browsers. It is not authentication, and it is not a cost boundary.

- Only an honest browser sends a true `Origin`. A program outside a browser can send any `Origin`.
- The service accepts a request without `Origin`.
- Anyone can make Browser Keys. A script can make keys and mint Session Tokens at the rate of the mint buckets.

These abuse risks stay with a correct origin list:

- A script can use the whole budgets of the Assistant. Every visitor then gets the refusals above until the window ends.
- A script that mints at the bucket rate keeps the Assistant's mint bucket empty while it runs, and honest visitors get `sessionTokensBusy`. The bucket protects the budgets, not the availability of one Assistant.
- The bucket of the public route is shared by every public Assistant of the service. A script that keeps it empty, from enough channels, stops minting for all of them while it runs.
- A script can use the realtime dictation starts of the Assistant: 12 in a row, then one every 5 seconds, for all its visitors. Other visitors then record clips instead until the limit refills. This limit bounds what one public Assistant takes from the realtime starts of your Organization and of the service. It does not isolate them: several public Assistants together can still use them up.
- The per-End-User limits do not slow such a script, because each new key is a new End User.

The caps of the whole Assistant bound the cost. Watch them, and suspend public access when you see abuse.

## Delete history

- **From the page.** `deleteConversation(conversationID)` deletes one Conversation of the current key at once. This function deletes all of them:

```ts
export async function deleteHistory(client: AssistantClient): Promise<void> {
  const tried = new Set<string>();
  let fresh = (await client.listConversations()).conversations.filter((conversation) => !tried.has(conversation.conversationID));
  while (fresh.length > 0) {
    for (const conversation of fresh) {
      tried.add(conversation.conversationID);
      await client.deleteConversation(conversation.conversationID).catch((error: unknown) => {
        if (!(error instanceof RequestFailed && error.code === "conversationNotFound")) {
          throw error;
        }
      });
    }
    fresh = (await client.listConversations()).conversations.filter((conversation) => !tried.has(conversation.conversationID));
  }
}
```

- **Retention.** The service deletes a Conversation once `retentionMinutes` have passed since its last message. See [Retention](conversations.md#retention).
- **Assistant deletion.** Deleting the Assistant deletes all its Conversations.
- **Your backend.** The erasure routes need the exact `bk_…` End User ID, which the SDK does not show, and no route lists the visitors.

Clearing site data, a change of scope or a disconnected wallet deletes nothing. The page only loses its way to that history, which stays until Retention or a deletion removes it.

## The dapp example

`packages/dapp` is a static portfolio dapp on a public Assistant. Its Client Tool `getPortfolio` takes no arguments and answers for the connected wallet, so the model cannot ask about another address. [Its README](https://github.com/ConfidentialCrabComputing/wisp-embed/tree/main/packages/dapp) shows how to run it.

- **Wallet mode** (`"portfolio": "wallet"`) reads only the native balance, with `eth_getBalance`, on Ethereum, Optimism, Polygon, Base and Arbitrum One. On another chain, the tool answers an error.
- **Fixtures mode** (`"portfolio": "fixtures"`) has three demo wallets with fixed holdings, and looks up nothing.
- It does no ERC-20 lookups and shows no NFTs.
- It asks the wallet for account access and for no signature or transaction.
- Each wallet and chain has its own scope, `eip155:<chainID>:<lowercase address>`.
