---
description: "Mint Session Tokens on your backend: the one route your backend needs, the rule that keeps End Users apart, and what to do when minting fails."
sidebar_label: "Session Tokens"
---

# Session Tokens

A Session Token lets one End User talk to one Assistant for 15 minutes. Your backend mints it with its API key, and the browser uses it. The API key itself never reaches the browser.

## Who issues the token

The [access mode](assistants.md#choose-the-access-mode) of the Assistant decides who mints its Session Tokens.

| Access mode | Who mints the token | How |
|---|---|---|
| `endUser` | Your backend | `mintSessionToken`, as on this page |
| `browserKey` | Your backend | The same route, request and answer. The service seals `keyBound` in the token, and your backend does not see it. See [One history per browser](#one-history-per-browser) |
| `noBackend` | The page | The SDK proves the page's Browser Key to the public route `POST /v1/assistants/{assistantID}/browser-session-tokens`. Your backend mints nothing: `mintSessionToken` gets 409 `noBackendAssistant`. See [Without a backend](static-sites.md) |

## The route

```ts
export interface SignedInUser {
  userID: string;
  firstName: string;
}

export async function sessionTokenFor(server: ServerClient, assistantID: string, user: SignedInUser): Promise<SessionToken> {
  return server.mintSessionToken({ assistantID, endUserID: user.userID, promptVariables: { firstName: user.firstName } });
}

export async function answerSessionTokenRequest(server: ServerClient, assistantID: string, user: SignedInUser | undefined): Promise<Response> {
  if (!user) {
    return new Response(null, { status: 401 });
  }
  const token = await sessionTokenFor(server, assistantID, user);
  return new Response(JSON.stringify(token), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
```

Mount `answerSessionTokenRequest` behind your own authentication, at any path, and pass it the user of your session. `ServerClient` and `createServerClient` come from `@usewisp/embed-server/serverClient`, and `SessionToken` from `@usewisp/embed-protocol/sessionToken`.

## The rules

- **The End User ID comes from your session.** Never read it from the request body, the query string or a header. The service believes whatever ID your backend names, so an ID taken from the browser lets any user read anyone's history.
- **The Prompt Variables come from your session too**, for the same reason. The Assistant can trust them because only your backend sets them: the browser cannot set or change them. A `noBackend` Assistant has none, since no backend sets them.
- **Use a stable ID per user**, such as your own user ID. The End User's history and daily limit belong to that ID.
- **Return the whole minted object**: `{ token, expiresIn, expiresAt }`, not just the token string.
- **Reject a request without a signed-in user.** A token for nobody is a token for anybody.

## Usage groups

To count the usage of several End Users together, for example the members of one customer account, add a `usageGroupID` when you mint:

```ts
server.mintSessionToken({ assistantID, endUserID: user.userID, usageGroupID: user.accountID, promptVariables: { firstName: user.firstName } });
```

- Every Turn, title and dictation of that token counts under the group. A token without `usageGroupID` counts under no group.
- Take the group from your session, like the End User ID.
- The service stores only a keyed hash of the group, never the ID itself. The same ID in two Organizations gives unrelated hashes.
- A new group applies from the next token on. Usage that is already counted stays under the group it had.
- Read the usage of a group with [`POST /v1/usage/end-users`](usage-and-limits.md#read-the-usage-of-end-users-and-usage-groups).
- Limit the monthly tokens of each group, and require a group on every token, with [the usage group limits](usage-and-limits.md#limit-usage-groups). While a group is required, a mint without `usageGroupID` is refused with 400.
- A `browserKey` Assistant takes usage groups like an `endUser` one, and a required group applies to it too.
- A `noBackend` token carries no usage group and needs none, even when the Organization requires one.

## Good to know

- **One client per process.** Create `createServerClient({ serviceURL, apiKey })` once and reuse it. It holds the connection and reopens it when needed.
- **The SDK renews the token itself.** It calls your route again two minutes before the token expires, also while the panel is idle.
- **Bounds.** An End User ID and a usage group ID are 1 to 256 characters each. The Prompt Variables are strings, every name is a slot of the template, and together they are at most 8 KB.
- **A restricted key** mints only for the Assistants it reaches.

## When minting fails

`mintSessionToken` throws `MintFailed`. Answer the browser with an error status; the SDK asks again on its next request.

| `error.failure` | Meaning |
|---|---|
| `{ failure: "refused", httpStatus: 403 }` | The Organization still waits for Wisp's approval |
| `{ failure: "refused", httpStatus: 404 }` | The Assistant does not exist, or the key does not reach it |
| `{ failure: "refused", httpStatus: 400 }` | A Prompt Variable that the template does not have, or a value out of bounds |
| `{ failure: "refused", httpStatus: 401 }` | The API key is wrong or revoked |
| `{ failure: "refused", httpStatus: 409 }` | The Assistant is in `noBackend` mode: the page mints its own tokens |
| Any other `failure` | The service could not be reached. Try again |

## Supported versions

The `browserKey` and `noBackend` modes need `@usewisp/embed-protocol`, `@usewisp/embed-sdk`, `@usewisp/embed-react` and `@usewisp/embed-server` 0.5.0 or later. The `endUser` mode works with earlier versions too.

An older SDK on a `browserKey` Assistant gets 401 `browserKeyRequired` on every request, since it cannot prove a Browser Key.

## One history per browser

An Assistant in `browserKey` mode keeps each Conversation for two holders: the End User that your backend names, and the Browser Key of the browser that created it. Use it when a token for an End User ID must not open what that End User wrote in another browser.

- **Your backend mints as usual.** The route, the request and the answer do not change. The service seals `keyBound` in the token, and your backend does not see it.
- **The page proves its Browser Key.** Create the client with `getSessionToken` and `browserKey: true`. With React, give the provider `getSessionToken` and `browserKey`. The SDK keeps the key in IndexedDB for the page's origin and proves it on every request. [The Browser Key](static-sites.md#the-browser-key) says where the key lives and when the browser loses it.
- **Each Conversation opens only for that End User, in the browser that created it.** A fresh token for the same End User in another browser or profile starts an empty history. A Conversation of another key answers as absent.
- **Without the option**, every request gets 401 `browserKeyRequired`, with a `message` that tells the integration what to change. A proof that does not verify gets 401 `unauthenticated`.
- **Usage, limits, metadata search, erasure and Retention stay by End User**, across all the browsers of that End User. Your backend's [search and erasure](conversations.md#erase-an-end-user-from-your-backend) cover the Conversations of every key.
- **Prompt Variables and usage groups work as in `endUser` mode.**

What the key proves:

- **A browser profile, not a person.** Whoever uses that profile while your backend signs them in as the End User reads its Conversations. So does any script that runs on the page, now or later: keep third-party scripts off the page.
- **Nothing about the End User ID.** Your backend chooses the End User ID, so it can make a key of its own and start a history for anyone. It cannot open a Conversation that another browser created.
- **Nothing after the key is gone.** Clearing the site's data, another browser, or a browser that drops the key starts an empty history. The old history stays until Retention deletes it or your backend erases it.

The [Console Copilot](console.md#the-console-copilot) does not use this mode.
