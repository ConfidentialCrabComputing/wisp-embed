---
description: "What each status means and what your interface should do, why a Turn can fail, the refusal codes, and fixes for common problems."
sidebar_label: "Statuses and errors"
---

# Statuses and errors

## Statuses

`useConversation().status`, or `useConversationStatus()`, is one of seven values.

| Status | Meaning | What your interface does |
|---|---|---|
| `disconnected` | No session is open | Show the input |
| `connecting` | A reopened Conversation is loading, or `resumeLatestConversation()` lists the Conversations | Show a loader |
| `connected` | Normal | Nothing |
| `error` | The last operation failed. `message` holds the code | Show a sentence for it, such as the one of [`failureSentence(message)`](transcript.md#default-sentences), and let the End User try again |
| `limit` | A usage limit was reached. `limitScope` says which: see [Limit scopes](#limit-scopes) | Say so, and disable Send until `retryAt` |
| `unavailable` | The service could not be reached right now | Say so. Disable Send until `retryAt` when it is set. The next send tries again |
| `attestation_failed` | The SDK could not verify the service, and stopped until the page reloads | Tell the user and offer a page reload, nothing else |

In React 0.5.0 or later, two `message` values of the `error` status come from your own `getSessionToken`, not from the service. It threw a `SessionTokenSourceError`, and the provider ended the open Conversation: see [Follow the signed-in End User](react.md#follow-the-signed-in-end-user).

| `message` | Meaning | What your interface does |
|---|---|---|
| `signedOut` | Your backend has nobody signed in | Ask the End User to sign in again |
| `endUserChanged` | Your backend has another End User signed in | Load your sign-in state again, so that `endUserKey` follows the new End User |

```tsx
export function StatusNotice() {
  const { status, retryAt } = useConversationStatus();
  if (status === "attestation_failed") {
    return <p>The assistant could not verify its server and stopped. Reload the page to try again.</p>;
  }
  if (status === "limit") {
    return <p>You reached the usage limit. Try again after {retryAt}.</p>;
  }
  if (status === "unavailable") {
    return <p>The assistant is unavailable right now. Try again in a moment.</p>;
  }
  return null;
}
```

A later success clears `error`, `unavailable` and `limit`. Only a page reload, or remounting the provider, clears `attestation_failed`.

## When a Turn fails

`sendUserMessage` resolves with `{ status: "failed", reason, endedBy }`: `endedBy` says who ended the Turn, see [Who ended the Turn](#who-ended-the-turn). The message also appears in `messages` with `failure` set, and with any text that was streamed before the failure: see [An answer](transcript.md#an-answer). A `modelFailed` outcome can also carry `detail`: see [Why the model failed](#why-the-model-failed).

| `reason` | Meaning | Tell the user |
|---|---|---|
| `modelUnavailable`, `modelMismatch` | The model could not be reached | Try again in a moment |
| `modelFailed` | The model stopped in the middle, or the Turn passed its 5 minutes. `detail` says why | Try again |
| `contextTooLong` | The message and its tool results do not fit the model | Send a shorter message, or start a new Conversation |
| `knowledgeBaseUnavailable` | The Knowledge Base could not be read | Try again in a moment |
| `conversationDeleted` | The Conversation was deleted during the Turn | Start a new Conversation |
| `refused` | The service refused the request. `code` and `httpStatus` say why: see [the codes](#refusal-codes). A 429 refusal also carries `retryAt` when the service gives a retry time | Depends on the code |
| `unauthenticated` | The SDK could not get a usable Session Token. When `getSessionToken` threw or rejected, returned something else than a token, or returned a token that expires in 120 s or less, `cause` holds the error | Check your token route |
| `channelFailed`, `busy`, `responseLost`, `streamBroken`, `requestRejected` | A connection problem. The status becomes `unavailable` | Try again in a moment |
| `cancelled` | The service cancelled the Turn: the End User pressed Stop, in this tab or in another one, or the Assistant has `cancelOnDisconnect` and the page lost the stream for 5 seconds. The text streamed before stays as `partialText`. `endedBy` is `endUser` only for a Stop in this page | After a Stop, nothing: the End User chose it. Otherwise, let them send it again |
| `aborted` | The page ended the wait for the answer: it left the Conversation, closed the client, or aborted the signal of the send. A Stop that the service did not confirm, or whose answer did not end within 5 seconds, also ends this way, with `endedBy` `endUser`. The Turn can still run in the service | Nothing: your page or the End User chose it |
| `interrupted` | The Turn ended with nothing stored after the message, for example when the service restarted during it. The answer is lost | The answer was lost. Send the message again |

The SDK never sends a message twice on its own. After a lost connection it reads the Conversation again and shows what was stored.

A `{ status: "limit" }` outcome is not a failure: see [Usage and limits](usage-and-limits.md#when-a-limit-is-reached).

### Who ended the Turn

Every failed outcome has `endedBy`. The SDK sets it where it builds the outcome.

| `endedBy` | Who ended the Turn | `reason` |
|---|---|---|
| `client` | Your page, or its client | `aborted`, and `unauthenticated` without `httpStatus`: the client got no usable Session Token from `getSessionToken`, or could not sign the mint of its Browser Key |
| `endUser` | A Stop in this page: the End User's Stop, or a call of `stop()` by your page | `cancelled` and `aborted` after the Stop, and any other reason when the service confirmed that it cancelled the Turn |
| `service` | The service: a failure of the model or of the Knowledge Base, a refusal, a cancel that this page did not ask for, or a Turn that stored nothing | `modelUnavailable`, `modelMismatch`, `modelFailed`, `turnExpired`, `contextTooLong`, `knowledgeBaseUnavailable`, `conversationDeleted`, `refused`, `unauthenticated` with `httpStatus` 401, `cancelled` without a Stop in this page (a Stop in another tab, or `cancelOnDisconnect`), `interrupted`, `protocolError` |
| `transport` | The connection between the page and the service | `channelFailed`, `busy`, `responseLost`, `streamBroken`, `requestRejected`, `tooLarge`, `attestationFailed` |

`classifyTurnOutcome(outcome)`, from `@usewisp/embed-sdk/turnStream`, reads a failed outcome and answers `{ endedBy, intended, sendAgainHelps, retryAt? }`.

- `intended` is `true` when `endedBy` is `endUser`, or the reason is `aborted`: the End User or your page chose the end.
- `sendAgainHelps` is `false` when the same message, sent again, cannot succeed: `contextTooLong`, `conversationDeleted`, `tooLarge`, `attestationFailed`, `protocolError`, a `modelFailed` with the `detail` `answerTooLong`, `outputTokenLimit` or `tooManyToolCalls`, a refusal, and a 401. A refusal can pass in three cases: a 5xx status other than `storedDataIntegrity`, a 429, and the codes `turnInProgress` and `toolResultsRequired`, once the running Turn or the open round ends. A 401 can pass only with the code `tokenExpired`.
- `retryAt` is the outcome's retry time. When it is set, send again after it.
- After `responseLost`, `streamBroken` or `requestRejected`, the service can have stored the message although the SDK could not read it back. Let the End User decide to send it again, or read the Conversation first.

To put a question back in the input when a limit refused it or its Turn failed on its own, and only when the End User did not type a new one meanwhile:

```tsx
export function useSendKeepingDraft(setDraft: (update: (current: string) => string) => void): (text: string) => Promise<void> {
  const { sendUserMessage } = useConversationControls();
  const putBack = (text: string) => setDraft((current) => current || text);
  return async (text) => {
    setDraft(() => "");
    let outcome: TurnOutcome;
    try {
      outcome = await sendUserMessage(text);
    } catch (error) {
      putBack(text);
      throw error;
    }
    if (outcome.status === "completed") {
      return;
    }
    if (outcome.status === "limit") {
      putBack(text);
      return;
    }
    const { intended, sendAgainHelps } = classifyTurnOutcome(outcome);
    if (!intended && sendAgainHelps) {
      putBack(text);
    }
  };
}
```

### Limit scopes

| `scope` | Which limit | `retryAt` |
|---|---|---|
| `endUserDay` | Tokens per End User per day | The next UTC midnight |
| `concurrentTurns` | Concurrent Turns per End User | Five seconds later |
| `organizationMonth` | The Organization's monthly tokens | The start of the next UTC month |
| `usageGroupMonth` | The monthly tokens of the token's usage group | The start of the next UTC month |
| `assistantDay` | `tokensPerDay` of the whole Assistant | When running Turns free enough tokens, else the next UTC midnight |
| `assistantMonth` | `tokensPerMonth` of the whole Assistant | When running Turns free enough tokens, else the start of the next UTC month |
| `assistantConcurrentTurns` | `concurrentTurns` of the whole Assistant | Five seconds later |

See [Read the retry time](usage-and-limits.md#read-the-retry-time). An SDK older than 0.5.0 does not know the three `assistant…` scopes and reports each of them as `endUserDay`.

### Why the model failed

A `modelFailed` outcome can carry `detail`, which says what went wrong. In `messages`, the failed message has it as `failureDetail`. The detail is stored with the Conversation, so a reopened Conversation and a recovered Turn show it too.

| `detail` | Meaning | Another attempt can help |
|---|---|---|
| `stalled` | The model sent nothing for 60 seconds | Yes |
| `turnDeadline` | The Turn passed its 5 minutes | Yes. A shorter request helps more |
| `streamBroken` | The model's stream broke before its end | Yes |
| `streamIncomplete` | The model's stream ended without its end marker, or announced Client Tool calls and sent none | Yes |
| `responseInvalid` | The model's response was not in the expected format: an error from the provider in the stream, or an unknown end, such as the provider's content filter | Usually. A content filter can block the same request again |
| `usageMissing` | The model did not report its token usage. The text it sent stays as unfinished text, not as an answer | Yes |
| `outputTokenLimit` | The answer, or the model's reasoning before it, reached the model's output limit | Rarely. Ask for a shorter answer, or split the task |
| `tooManyToolCalls` | The model asked for more than 64 Client Tool calls in one round (16 with an older SDK), or for more calls after the 8 rounds of one message | Rarely. Split the task |
| `toolCallsInvalid` | The model's Client Tool calls were malformed (a call without an ID or a name, two calls with one ID), or the Assistant has no Client Tools | Yes, for a malformed round. For an Assistant without Client Tools, remove the tools from its instructions or add them |
| `answerTooLong` | The answer and its Client Tool calls passed 1 MB | No. Ask for a shorter answer |

`detail` holds only these codes. It never holds the provider's error, the model's reasoning, the arguments of a call, or an ID. A failure stored by an older release, or read by an older SDK, has no `detail`. Treat a `detail` that you do not know as no `detail`. `{ reason: "modelFailed", detail: "streamBroken" }` is the model's stream, and `{ reason: "streamBroken" }` is the connection between the page and the service.

To try again, send a new message, for example the same text. The SDK never sends a failed Turn again, and never runs a Client Tool handler again by itself. When the Turn failed after a round of Client Tool calls, that round and its results stay in the Conversation, and the model reads them with the next message. The model can ask for the same tool again in a new round. A handler that changes data, such as a payment or an email, must not do it twice: check whether it was already done, or ask the End User to confirm.

## Refusal codes

The service answers a refused request with an HTTP status and a code. In the page it is the `code` of a failed outcome and the `message` of the `error` status. On the backend it is `error` in the response body.

| Code | Status | Meaning |
|---|---|---|
| `originNotAllowed` | 403 | The page's origin is not in the Assistant's allowed origins |
| `organizationPendingApproval` | 403 | Wisp has not approved the Organization yet |
| `organizationNotLinked` | 403 | The Organization is not linked to the Console, so no Turn and no dictation, clip or realtime, can run. Link it: see [Members and passkeys](members.md#link-the-console-to-an-organization-made-with-the-command-line) |
| `organizationUnavailable` | 503 | The service could not check the Organization's Console link, for a Turn or a dictation. Try again in a moment |
| `unauthenticated` | 401 | A wrong, revoked or missing credential, or a token for another Assistant. Also a Browser Key proof that does not verify, and a Session Token that does not match the Assistant's access mode, such as a token without the `keyBound` mark on a `browserKey` Assistant |
| `browserKeyRequired` | 401 | A `browserKey` Assistant got a request without the Browser Key proof header. The SDK is older than 0.5.0, or the client has no `browserKey: true`. The body has a `message` that says so. See [One history per browser](session-tokens.md#one-history-per-browser) |
| `tokenExpired` | 401 | The Session Token expired, or it has no usage group and the Organization now requires one. The SDK renews it and sends again by itself |
| `forbidden` | 403 | The credential may not do this, for example a restricted key that creates an Assistant |
| `publicAccessOff` | 403 | The public access of an Assistant without a backend is off. A mint and new work (a Turn, a Contextual Update, a document upload, a dictation) are refused. Lists, reads, deletes and the cancel of a running Turn still work until the token expires. See [Suspend public access](static-sites.md#suspend-public-access) |
| `assistantNotFound`, `conversationNotFound` | 404 | It does not exist, was deleted, or is out of the credential's reach |
| `turnInProgress` | 409 | This Conversation already has a Turn running, for example in another tab |
| `turnExceedsAssistantBudget` | 409 | The Turn alone holds more tokens than the Assistant's `tokensPerDay` or `tokensPerMonth`. It can never fit. No `retryAt` |
| `attachmentBudgetExhausted` | 429 | The upload, or the images of the message, do not fit in what is left of the Assistant's `attachmentBytesPerDay` today. `retryAt` is the next UTC midnight, also in `Retry-After`. It is not a `limit`: keep Send open, and let the End User send the text without the attachment |
| `attachmentExceedsAssistantBudget` | 409 | The document, or the images of the message together, are larger than the whole `attachmentBytesPerDay`. No `retryAt` |
| `assistantDocumentReaderBusy` | 429 | The Assistant's `concurrentDocumentReads` are all taken by its End Users. `Retry-After` is 5 seconds. The SDK sends the document again: see [Documents](documents.md#refusals) |
| `dictationBudgetExhausted` | 429 | The Assistant's `dictationSecondsPerDay` is spent for today. `retryAt`, in the body and in `Retry-After`, is the next UTC midnight. See [Dictation](dictation.md#daily-allowance) |
| `dictationExceedsAssistantBudget` | 409 | The clip is longer than the whole `dictationSecondsPerDay`. No `retryAt` |
| `sessionTokenRequired` | 409 | The page asked for a public Session Token, but the Assistant has a backend. Give the client `getSessionToken`. The SDK does not ask again for the life of the client |
| `noBackendAssistant` | 409 | Your backend asked for a Session Token for an Assistant without a backend. Its pages mint their own tokens: see [Without a backend](static-sites.md#the-page) |
| `sessionTokensBusy` | 429 | The public mint route is busy, for this client, for this Assistant or for all Assistants without a backend. `Retry-After` gives the time. The SDK does not ask again before it. See [Public Session Tokens](limits.md#public-session-tokens) |
| `accessModeImmutable` | 409 | A replacement of the Assistant names another `access`. The access mode is set at creation and never changes: create another Assistant |
| `assistantChanged` | 409 | The Assistant changed since the version you sent in `ifUpdatedAt`, or another write changed it while the service wrote yours. Nothing was written. Read the Assistant again, and send the change again |
| `toolResultsRequired`, `toolResultsMismatch` | 409 | A round of Client Tool calls is open or was answered elsewhere. The SDK handles both |
| `invalidRequest` | 400 | A field is wrong. `issues` lists each one with its path |
| `busy` | 503 | The service is busy. Try again after the time it gives |
| `storedDataIntegrity` | 500 | Stored data failed its check and was not served. Tell Wisp |

The codes of dictation are on the [Dictation](dictation.md#refusals) page, and those of the Knowledge Base on the [backend API](api.md#knowledge-base) page.

## Common problems

**Nothing comes back, and the status is `error` with `originNotAllowed`.** Add the exact origin of your page to the Assistant's allowed origins: scheme, host and port, such as `http://localhost:3000`.

**The token route answers 403.** The Organization still waits for Wisp's approval. See [Get Wisp's approval](organization.md#get-wisps-approval).

**Every send and every dictation answers `refused` with `organizationNotLinked`.** The Organization was created with the command line and is not linked to the Console yet. See [Members and passkeys](members.md#link-the-console-to-an-organization-made-with-the-command-line).

**The status is `error` or the outcome is `unauthenticated`.** `getSessionToken` threw, returned something else than the whole token object, or returned a token that expires in 120 s or less. Then the failed outcome, or the rejected request, has a `cause` that holds what it threw, the schema error of what it returned, or an error that gives the expiry. In React, `onError` gets it in `context.cause`. An `unauthenticated` with an `httpStatus` of 401 and no `cause` comes from the service: see [the codes](#refusal-codes). Open your token route in the browser's network tab.

**The model never calls my tool.** Make the description say when to use it. Check that the component with `useConversationClientTool` is mounted: without a handler, the model gets an error instead of a result.

**The Assistant ignores the Knowledge Base.** Check that the file is **Indexed** with at least one passage, and that it is in the Assistant of this environment. A file that shows **No usable text** has no passage: upload its text instead. When no passage fits the question well enough, the model gets none.

**One End User sees another End User's history.** The provider needs `endUserKey={endUserID}` or `key={endUserID}`, and the End User ID must come from your backend's session. See [Session Tokens](session-tokens.md#the-rules) and [Follow the signed-in End User](react.md#follow-the-signed-in-end-user).

**Everything is `unavailable` for a few minutes.** The service is being updated; the next request tries again. A reply that was streaming is not resent: the SDK shows what was stored.

**`browserKeyRequired` on a `browserKey` Assistant.** Update the SDK to 0.5.0 or later, and create the client with `getSessionToken` and `browserKey: true`. See [One history per browser](session-tokens.md#one-history-per-browser).

**`sessionTokenRequired` on an Assistant with a backend.** A client without `getSessionToken` asks for a public token. In React, a provider that renders while your sign-in still loads, with `getSessionToken={undefined}`, does that. Render no provider until your token source is ready.

**`attestation_failed` right after a service update.** The browser still holds the previous release's data. A reload fixes it.
