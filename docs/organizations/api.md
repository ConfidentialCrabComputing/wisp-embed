---
description: "Reference of the backend API: how to call it through the server package, every route with its body and answer, and the refusals."
sidebar_label: "Backend API"
---

# Backend API

Your backend calls the API with an API key, through `@usewisp/embed-server`. Session Tokens have their own method, `mintSessionToken`; everything else goes through `request`.

## Calling the API

The service answers only through its encrypted channel, never to plain HTTP. `createServerClient` opens that channel, checks the service and adds your API key:

```ts
import type { ServerClient, ServerRequest } from "@usewisp/embed-server/serverClient";

export async function call<Answer>(server: ServerClient, request: ServerRequest, ...statuses: number[]): Promise<Answer> {
  const answer = await server.request(request);
  if (!(answer instanceof Response)) {
    throw new Error(`${request.method} ${request.path} failed: ${answer.failure}`);
  }
  if (!statuses.includes(answer.status)) {
    const refusal = (await answer.json().catch(() => ({}))) as { error?: string };
    throw new Error(`${request.method} ${request.path} failed with HTTP ${answer.status} ${refusal.error ?? ""}`);
  }
  if (answer.status === 204) {
    return undefined as Answer;
  }
  return (await answer.json()) as Answer;
}
```

- `server` is `createServerClient({ serviceURL: "https://api.embed.usewisp.io", apiKey })`. Keep one per process.
- `request({ method, path, body? })` returns a `Response`, or an object with `failure` when the connection failed. Check both, as `call` does.
- The guides use this `call` helper. It is in `packages/server/examples/guideBackend.ts` in the repository.

## Refusals

A refused request has an HTTP status and a body `{ "error": "<code>" }`.

| Status | Code | Meaning |
|---|---|---|
| 400 | `invalidRequest` | A field is wrong. `issues: [{ path, message }]` names each one |
| 401 | `unauthenticated` | The key is missing, wrong or revoked |
| 403 | `organizationPendingApproval` | Wisp has not approved the Organization yet |
| 403 | `forbidden` | A restricted key on a route that needs full access |
| 404 | `assistantNotFound` | The Assistant does not exist, or the key does not reach it |
| 413 | `payloadTooLarge` | The body is over 64 KB (256 KB for an Assistant document, 512 KB for `POST /v1/usage/end-users`, `POST /v1/usage-groups/read` and `POST /v1/usage-groups/report`, 16 MB for a Knowledge Base file) |

"Any key" below means a full-access key, or a restricted key that reaches the Assistant.

## Organization and models

| Route | Key | Answer |
|---|---|---|
| `GET /v1/organization` | Any | `{ organizationID, name, hasRecoveryKey, hasPasskeys }` |
| `GET /v1/models` | Any | `{ models: [{ modelID, label, default, images, outputTokens, price, regions }] }`. `outputTokens` is the model's output budget, which a Turn holds before it starts. `price` is in USD per million tokens |

## Assistants

The document is described in the [Assistant document reference](assistant-document.md).

| Route | Key | Answer |
|---|---|---|
| `POST /v1/assistants` | Full access | 201 `{ assistantID, document, createdAt, updatedAt, knowledgeRevision, modelWithdrawal }` |
| `GET /v1/assistants` | Any | `{ assistants: [...] }`, those the key reaches |
| `GET /v1/assistants/{assistantID}` | Any | The Assistant |
| `POST /v1/assistants/check` | Full access | 204 when the service would save the document; 400 `invalidRequest` with its issues otherwise. Nothing is saved. It checks the access rules only when the document names `access`: see [Access](assistant-document.md#access) |
| `PUT /v1/assistants/{assistantID}` | Any | 200. The whole document is replaced. With `?ifUpdatedAt=<updatedAt>`, it is replaced only while the Assistant's `updatedAt` is that value; otherwise 409 `assistantChanged` and nothing is saved. A document that names another `access` gets 409 `accessModeImmutable`. A document without `publicAccess` keeps the stored value |
| `PUT /v1/assistants/{assistantID}/public-access` with `{ publicAccess }` | Any | 200 with the Assistant. It changes only `publicAccess` of a `noBackend` Assistant, and answers without a write when the value is already set. 400 `invalidRequest` for an Assistant with a backend, or to turn access on while the document breaks a rule of a `noBackend` Assistant. With `?ifUpdatedAt=<updatedAt>`, 409 `assistantChanged` when the Assistant changed since that version, and nothing is saved. Without it, the service tries again when another write lands at the same time, and answers 409 `assistantChanged` after 3 such races: send the change again |
| `DELETE /v1/assistants/{assistantID}` | Any | 204. Its Conversations and Knowledge Base files are deleted too |

## Session Tokens

| Route | Key | Answer |
|---|---|---|
| `POST /v1/assistants/{assistantID}/session-tokens` with `{ endUserID, usageGroupID?, promptVariables? }` | Any | 201 `{ token, expiresAt, expiresIn }`. 409 `noBackendAssistant` for a `noBackend` Assistant |
| `POST /v1/assistants/{assistantID}/browser-session-tokens` with `{}` | None | For the browser only. See below |

Use `server.mintSessionToken(...)` instead of the first route: see [Session Tokens](session-tokens.md).

The second route is the public mint of a `noBackend` Assistant. Your backend does not call it: the SDK does, with a proof of the page's Browser Key and no credential. It names no End User ID, Prompt Variable or usage group: the End User ID comes from the Browser Key. It answers 201 `{ token, expiresAt, expiresIn }`, or one of these refusals:

| Status | Code | Meaning |
|---|---|---|
| 401 | `unauthenticated` | No valid proof of a Browser Key |
| 403 | `organizationPendingApproval` | Wisp has not approved the Organization yet |
| 403 | `publicAccessOff` | Public access of the Assistant is suspended |
| 403 | `originNotAllowed` | The page's origin is not an allowed origin |
| 404 | `assistantNotFound` | No such Assistant |
| 409 | `sessionTokenRequired` | The Assistant has a backend, which mints its tokens |
| 429 | `sessionTokensBusy` | Too many mints at once. `Retry-After` says when to try again |

## Knowledge Base

| Route | Key | Answer |
|---|---|---|
| `PUT /v1/assistants/{assistantID}/knowledge-base/files/{fileID}` with `{ name, mediaType, content }` | Any | 202 with the file, in state `indexing`. The same `fileID` again: 200 with the stored file, unchanged |
| `GET /v1/assistants/{assistantID}/knowledge-base` | Any | `{ revision, files: [{ fileID, name, mediaType, bytes, state, passageCount, createdAt, updatedAt }] }`, the newest first |
| `DELETE /v1/assistants/{assistantID}/knowledge-base/files/{fileID}` | Any | 204 |

`fileID` is a UUID that you make. `state` is `indexing`, `indexed` or `failed`.

| Status | Code | Meaning |
|---|---|---|
| 415 | `unsupportedFormat` | `mediaType` is not `text/plain`, `text/markdown` or `text/html` |
| 413 | `fileTooLarge` | The content is over 5 MB |
| 409 | `knowledgeBaseFull` | The Assistant already holds 1,000 files or 50 MB |
| 404 | `knowledgeFileNotFound` | No such file |

## API keys

| Route | Key | Answer |
|---|---|---|
| `POST /v1/api-keys` with `{ name, assistantIDs? }` | Full access | 201 with the key's details and its `key`, shown only here |
| `GET /v1/api-keys` | Full access | `{ apiKeys: [{ keyID, name, assistantIDs, createdByMember, createdAt, lastUsedAt, state, pendingUntil }] }` |
| `DELETE /v1/api-keys/{keyID}` | Full access | 204. 409 `lastFullAccessKey` for the last key that reaches every Assistant |

- `state` is `active` or `pending`. A pending key is a request that a Member made in the Console: see [API keys](api-keys.md).
- `createdByMember` is the user ID of the Member who requested the key, or `null` for a key that your backend got.

## Usage

| Route | Key | Answer |
|---|---|---|
| `GET /v1/usage` | Any | `{ month, organization: { monthlyTokenLimit, usedTokens, remainingTokens }, assistants: [{ assistantID, inputTokens, cachedInputTokens, outputTokens, dictatedSeconds }], assistantBudgets: [{ assistantID, day, month, concurrentTurns, organizationBindsFirst }], unavailableAssistantBudgets: [assistantID] }`. `assistantBudgets` has a row for each Assistant with `tokensPerDay`, `tokensPerMonth` or `concurrentTurns`: `day` and `month` are `{ limit, usedTokens, heldTokens, remainingTokens, resetsAt }` or `null`, and `concurrentTurns` is `{ limit, running }` or `null` |
| `GET /v1/usage/report?from=YYYY-MM-DD&to=YYYY-MM-DD&granularity=day` | Any | `{ from, to, granularity, organization: totals, rows: [{ bucket, assistantID, modelID, ...totals }] }`, with totals `{ inputTokens, cachedInputTokens, outputTokens, dictatedSeconds, records, estimatedRecords, unpricedRecords, costUSD }`. See [Read a usage report](usage-and-limits.md#read-a-usage-report) |
| `POST /v1/usage/end-users` with `{ from, to, granularity?, endUserIDs?, usageGroupIDs? }` | Any, not a Member | `{ from, to, granularity, rows: [{ endUserID or usageGroupID, bucket, assistantID, modelID, ...totals }] }`, 1 to 100 IDs in all. See [Read the usage of End Users and usage groups](usage-and-limits.md#read-the-usage-of-end-users-and-usage-groups) |
| `POST /v1/usage-groups/report` with `{ from, to, granularity?, usageGroupIDs }` | Any | The same rows for 1 to 100 usage groups |
| `GET /v1/usage-groups/policy` | Any | `{ defaultMonthlyTokenLimit, required }`. See [Limit usage groups](usage-and-limits.md#limit-usage-groups) |
| `PUT /v1/usage-groups/policy` with `{ defaultMonthlyTokenLimit, required }` | Full access | The same object |
| `POST /v1/usage-groups/read` with `{ usageGroupIDs }` | Full access | `{ month, groups: [{ usageGroupID, monthlyTokenLimit, limitSource, usedTokens, heldTokens, remainingTokens }] }`, 1 to 100 IDs |
| `PUT /v1/usage-groups/limit` with `{ usageGroupID, monthlyTokenLimit }` | Full access | The answer of `read` for this group. `null` removes the group's own limit |

## End User Conversations

For erasure. The answers hold IDs, dates and counts, never content.

| Route | Key | Answer |
|---|---|---|
| `POST /v1/assistants/{assistantID}/end-user-conversations/search` with `{ endUserID, cursor?, limit? }` | Any | `{ conversations: [{ conversationID, createdAt, lastMessageAt, messageCount }], nextCursor? }`. `limit` is 1 to 100, 50 by default |
| `POST /v1/assistants/{assistantID}/end-user-conversations/delete` with `{ endUserID, conversationIDs? }` | Any | `{ deletedCount }`. Without `conversationIDs` (1 to 100), all of that End User's Conversations on the Assistant |

## What the API key cannot do

- **Read a Conversation's content.** No route returns it. But in `endUser` mode, the key can mint a Session Token for any End User ID and read that history through the SDK.
- **Open a Conversation that another browser created, on a `browserKey` Assistant.** A token that the key mints opens only what the Browser Key of its page created, so a token with a new key opens an empty history. The search and the erasure still cover every key of the End User. See [One history per browser](session-tokens.md#one-history-per-browser).
- **Mint for a `noBackend` Assistant**: 409 `noBackendAssistant`. The search and the erasure need the exact End User ID that a Browser Key gives (`bk_…`), and no route lists the visitors.
- **Approve an API key or a Member, link the Console, or replace the enrollment key.** The enrollment key signs these: use the [command line](cli.md), or the functions of `@usewisp/embed-server/onboarding` and `@usewisp/embed-server/keyApproval` that it is built on.
