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
| `connecting` | A reopened Conversation is loading | Show a loader |
| `connected` | Normal | Nothing |
| `error` | The last operation failed. `message` holds the code | Show it, and let the user try again |
| `limit` | A usage limit was reached | Say so, and disable Send until `retryAt` |
| `unavailable` | The service could not be reached right now | Say so. Disable Send until `retryAt` when it is set. The next send tries again |
| `attestation_failed` | The SDK could not verify the service, and stopped until the page reloads | Tell the user and offer a page reload, nothing else |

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

`sendUserMessage` resolves with `{ status: "failed", reason }`. The message also appears in `messages` with `failure` set, and with any text that was streamed before the failure.

| `reason` | Meaning | Tell the user |
|---|---|---|
| `modelUnavailable`, `modelMismatch` | The model could not be reached | Try again in a moment |
| `modelFailed` | The model stopped in the middle, or the Turn passed its 5 minutes | Try again |
| `contextTooLong` | The message and its tool results do not fit the model | Send a shorter message, or start a new Conversation |
| `knowledgeBaseUnavailable` | The Knowledge Base could not be read | Try again in a moment |
| `conversationDeleted` | The Conversation was deleted during the Turn | Start a new Conversation |
| `refused` | The service refused the request. `code` and `httpStatus` say why: see [the codes](#refusal-codes) | Depends on the code |
| `unauthenticated` | The SDK could not get a usable Session Token | Check your token route |
| `channelFailed`, `busy`, `responseLost`, `streamBroken`, `requestRejected` | A connection problem. The status becomes `unavailable` | Try again in a moment |
| `aborted`, `interrupted` | The page closed the session, or the Turn ended with nothing stored | Send again |

The SDK never sends a message twice on its own. After a lost connection it reads the Conversation again and shows what was stored.

A `{ status: "limit" }` outcome is not a failure: see [Usage and limits](usage-and-limits.md#when-a-limit-is-reached).

## Refusal codes

The service answers a refused request with an HTTP status and a code. In the page it is the `code` of a failed outcome and the `message` of the `error` status. On the backend it is `error` in the response body.

| Code | Status | Meaning |
|---|---|---|
| `originNotAllowed` | 403 | The page's origin is not in the Assistant's allowed origins |
| `organizationPendingApproval` | 403 | Wisp has not approved the Organization yet |
| `organizationNotLinked` | 403 | The Organization is not linked to the Console, so no Turn can run. Link it: see [Members and passkeys](members.md#link-the-console-to-an-organization-made-with-the-command-line) |
| `organizationUnavailable` | 503 | The service could not check the Organization's Console link. Try again in a moment |
| `unauthenticated` | 401 | A wrong, revoked or missing credential, or a token for another Assistant |
| `tokenExpired` | 401 | The Session Token expired, or it has no usage group and the Organization now requires one. The SDK renews it and sends again by itself |
| `forbidden` | 403 | The credential may not do this, for example a restricted key that creates an Assistant |
| `assistantNotFound`, `conversationNotFound` | 404 | It does not exist, was deleted, or is out of the credential's reach |
| `turnInProgress` | 409 | This Conversation already has a Turn running, for example in another tab |
| `toolResultsRequired`, `toolResultsMismatch` | 409 | A round of Client Tool calls is open or was answered elsewhere. The SDK handles both |
| `invalidRequest` | 400 | A field is wrong. `issues` lists each one with its path |
| `busy` | 503 | The service is busy. Try again after the time it gives |
| `storedDataIntegrity` | 500 | Stored data failed its check and was not served. Tell Wisp |

The codes of dictation are on the [Dictation](dictation.md#refusals) page, and those of the Knowledge Base on the [backend API](api.md#knowledge-base) page.

## Common problems

**Nothing comes back, and the status is `error` with `originNotAllowed`.** Add the exact origin of your page to the Assistant's allowed origins: scheme, host and port, such as `http://localhost:3000`.

**The token route answers 403.** The Organization still waits for Wisp's approval. See [Get Wisp's approval](organization.md#get-wisps-approval).

**Every send answers `refused` with `organizationNotLinked`.** The Organization was created with the command line and is not linked to the Console yet. See [Members and passkeys](members.md#link-the-console-to-an-organization-made-with-the-command-line).

**The status is `error` or the outcome is `unauthenticated`.** `getSessionToken` threw, or returned something else than the whole token object. Open your token route in the browser's network tab.

**The model never calls my tool.** Make the description say when to use it. Check that the component with `useConversationClientTool` is mounted: without a handler, the model gets an error instead of a result.

**The Assistant ignores the Knowledge Base.** Check that the file is **Indexed** with at least one passage, and that it is in the Assistant of this environment. A file that shows **No usable text** has no passage: upload its text instead. When no passage fits the question well enough, the model gets none.

**One user sees another user's history.** The provider needs `key={endUserID}`, and the End User ID must come from your backend's session. See [Session Tokens](session-tokens.md#the-rules).

**Everything is `unavailable` for a few minutes.** The service is being updated; the next request tries again. A reply that was streaming is not resent: the SDK shows what was stored.

**`attestation_failed` right after a service update.** The browser still holds the previous release's data. A reload fixes it.
