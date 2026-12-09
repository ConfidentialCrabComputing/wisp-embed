---
description: "Mint Session Tokens on your backend: the one route your backend needs, the rule that keeps End Users apart, and what to do when minting fails."
sidebar_label: "Session Tokens"
---

# Session Tokens

A Session Token lets one End User talk to one Assistant for 15 minutes. Your backend mints it with its API key, and the browser uses it. The API key itself never reaches the browser.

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
- **The Prompt Variables come from your session too**, for the same reason.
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
| Any other `failure` | The service could not be reached. Try again |
