---
description: "The usage limits, what counts as usage, what happens when a limit is reached, and how to read your usage and its cost per day."
sidebar_label: "Usage and limits"
---

# Usage and limits

Usage is counted in tokens: the text that goes to the model and the text that comes back. These limits bound it.

| Limit | Who sets it | Resets |
|---|---|---|
| **Monthly tokens of the Organization** | Wisp, when it approves the Organization. Ask Wisp to change it | At the start of each UTC month |
| **Monthly tokens of a usage group** | You, for every group and for one group. See [Limit usage groups](#limit-usage-groups) | At the start of each UTC month |
| **Tokens per End User per day** | You, on each Assistant | At UTC midnight |
| **Concurrent Turns per End User** | You, on each Assistant | When a running Turn ends |
| **Tokens of the whole Assistant per day and per month** | You, on each Assistant, when you need it. See [Assistant-wide caps](#assistant-wide-caps) | At UTC midnight, and at the start of each UTC month |
| **Concurrent Turns of the whole Assistant** | You, on each Assistant, when you need it | When a running Turn ends |
| **Attachment bytes of the whole Assistant per day** | You, on each Assistant, when you need it | At UTC midnight |
| **Document reads at once on the whole Assistant** | You, on each Assistant, when you need it | When a read ends |
| **Dictation seconds of the whole Assistant per day** | You, on each Assistant, when you need it | At UTC midnight |

The daily limit keeps one user from spending the whole month. The concurrency limit keeps one user from running many answers at once: 1 fits most products.

## What counts

- Every Turn: the prompt, the history that is sent, Knowledge Base passages, tool results, images, and the answer.
- The short title that the model writes for a new Conversation.
- Not dictation: its seconds are reported apart and count against no token limit. They count against `dictationSecondsPerDay` when you set it.
- Not the bytes of attachments: the text of a document and the images count as tokens, and their bytes count against `attachmentBytesPerDay` when you set it.

A long Conversation costs more per message, because its history is sent each time.

## When a limit is reached

The refused message is not stored and uses no tokens. The send resolves with `{ status: "limit", scope, retryAt }`, and the status becomes `limit`.

| `scope` | Which limit | `retryAt` |
|---|---|---|
| `endUserDay` | Tokens per End User per day | The next UTC midnight |
| `organizationMonth` | The Organization's monthly tokens, or its Wisp billing allowance | The start of the next UTC month, or when the allowance renews |
| `usageGroupMonth` | The monthly tokens of the token's usage group | The start of the next UTC month |
| `concurrentTurns` | Concurrent Turns per End User | Five seconds later |
| `assistantMonth` | `tokensPerMonth` of the Assistant | When the Turns that run now can free enough tokens: five seconds later, or when older holds expire. Otherwise the start of the next UTC month |
| `assistantDay` | `tokensPerDay` of the Assistant | When the Turns that run now can free enough tokens: five seconds later, or when older holds expire. Otherwise the next UTC midnight |
| `assistantConcurrentTurns` | `concurrentTurns` of the Assistant | Five seconds later |

`useConversationStatus().limitScope` gives the `scope` of the latest refusal. An SDK older than 0.5.0 does not know the three `assistant…` scopes and reports each of them as `endUserDay`, which reads as a limit of the End User: use 0.5.0 or later on an Assistant with these caps.

Tell the End User when to come back, and disable Send until `retryAt`. For `organizationMonth`, every End User of every Assistant is stopped: watch your usage so that it does not happen. For the three `assistant…` scopes, every End User of that Assistant is stopped.

### Read the retry time

- `retryAt` is the earliest time at which the same message can fit. It is not a promise. A send at that time can be refused again, with a new `retryAt`.
- For `assistantDay` and `assistantMonth`, an early `retryAt` means that Turns run now and hold tokens. When they end, they keep only the tokens they used. A `retryAt` at the next UTC midnight or month means that no running Turn can free enough tokens.
- Tell the End User the time in their own time zone. Every window of the service is in UTC.

### Refusals that are not limits

These refusals are failed outcomes, `{ status: "failed", reason: "refused", endedBy: "service", code, httpStatus }`. The status does not become `limit`, so keep Send open.

| `code` | Status | Meaning | `retryAt` |
|---|---|---|---|
| `turnExceedsAssistantBudget` | 409 | The Turn alone holds more tokens than `tokensPerDay` or `tokensPerMonth`: its request and the whole output budget of the model. It can never fit. Raise the cap | None |
| `attachmentBudgetExhausted` | 429 | The images of the message do not fit in what is left of `attachmentBytesPerDay` today. The End User can send the text without the images at once | The next UTC midnight, also in `Retry-After` |
| `attachmentExceedsAssistantBudget` | 409 | The images of the message together are larger than the whole `attachmentBytesPerDay` | None |

The upload of a document gets the same two attachment codes: see [Documents](documents.md#shared-daily-budget). Dictation has its own: see [Daily allowance](dictation.md#daily-allowance).

## Assistant-wide caps

The limits per End User bound one End User. The Assistant-wide caps bound one Assistant, for every End User and every Browser Key together. Set them in the Assistant document under `limits`, or in the Console on the Assistant. The bounds are in [Limits](limits.md#assistant-wide-caps).

| Field of `limits` | Console field | Refusal |
|---|---|---|
| `tokensPerDay` | **Assistant tokens per day** | `limit` with `assistantDay`, or 409 `turnExceedsAssistantBudget` |
| `tokensPerMonth` | **Assistant tokens per month** | `limit` with `assistantMonth`, or 409 `turnExceedsAssistantBudget` |
| `concurrentTurns` | **Concurrent Turns on the Assistant** | `limit` with `assistantConcurrentTurns` |
| `attachmentBytesPerDay` | **Attachment bytes per day** | 429 `attachmentBudgetExhausted`, or 409 `attachmentExceedsAssistantBudget` |
| `concurrentDocumentReads` | **Concurrent document reads** | 429 `assistantDocumentReaderBusy`. The SDK sends the document again |
| `dictationSecondsPerDay` | **Dictation seconds per day** | 429 `dictationBudgetExhausted`, or 409 `dictationExceedsAssistantBudget` |

- **Tokens.** Before a Turn starts, the service holds the tokens that the Turn can use: the estimated request (the prompt, the history, the Knowledge Base passages, tool results and images), plus the model's output budget (`outputTokens` in `GET /v1/models`). Like every hold, it also counts against the End User, usage group and Organization limits until the Turn ends. A cap admits the Turn only when the tokens used and held in the window leave room for its hold.
- **A cap smaller than one Turn.** A Turn whose hold alone is larger than the cap can never fit, so the service refuses it with no time to retry: the send resolves `{ status: "failed", reason: "refused", endedBy: "service", httpStatus: 409, code: "turnExceedsAssistantBudget" }`, and the status does not change. Raise the cap. The Console warns under a cap that is not more than the model's output budget.
- **Titles.** After the first answer of a Conversation, the title call holds its estimate, from the first message and answer, until the title is written. On an Assistant with a token cap, the service makes the title call only when that hold fits the caps. Otherwise the Conversation keeps its first title, the start of its first message.
- **Held and used.** When a Turn ends, its hold is replaced by the tokens it used: the provider's report, or an estimate when the provider sent none. They can be more than the hold, so the Turns already admitted can take the Assistant past its cap. The next Turn is then refused until the window has room again. A Turn that stops early, cancelled or failed, releases what it did not use when it ends.
- **The Organization first.** The Organization's monthly limit is checked before the Assistant's caps. When it leaves no more tokens than a cap still leaves, it runs out first, and the **Usage** screen marks the Assistant _Organization limit binds first_. An Assistant that reached its cap does not stop the others: they can still use what the Organization's limit leaves.
- **Client Tool results.** Results sent when a cap is reached, or by a Turn larger than a cap, are stored without a model call, as for every limit.
- The service counts the concurrent Turns and the document reads of an Assistant in the memory of its process, so the count holds for the one instance that the service runs.
- A change takes effect at the next Turn, upload or dictation. A realtime dictation keeps the allowance it was accepted with: see [Daily allowance](dictation.md#daily-allowance).

### With a backend and without one

On an Assistant with a backend, every cap is optional. Your backend gives each End User their ID, so the limits per End User bound each person.

On an Assistant without a backend, the End User ID comes from the Browser Key. A visitor who makes a new key, for example in a private window, is a new End User with new limits per End User. The Assistant-wide caps are then the real bound of your cost:

- `tokensPerDay`, `tokensPerMonth` and `concurrentTurns` are required.
- `attachmentBytesPerDay` is required when the Assistant takes images or documents. `concurrentDocumentReads` is required when it takes documents.
- `dictationSecondsPerDay` is required when dictation is on.

No cap has a share per End User. One Browser Key can take the whole day of a cap, and the cap then refuses every visitor until it resets. Text still works when the attachment budget or the dictation allowance is spent. Choose each cap for that case. See [Shared budgets](static-sites.md#shared-budgets).

### Monitor the caps

| What | Where you see it |
|---|---|
| Tokens of the Assistant today and this month | `GET /v1/usage`, in `assistantBudgets`, and the **Assistant caps** table of the Console's **Usage** screen |
| Turns that run now on the Assistant | The same, in `concurrentTurns.running` |
| Attachment bytes used today | Nowhere. No route gives them |
| Document reads that run now | Nowhere. No route gives them |
| Dictation seconds | The usage report gives the billed `dictatedSeconds` per bucket, not the seconds left today |

The capabilities of the page give `maxAttachmentBytesPerDay`, `documents.maxConcurrentReads` and `maxDictationSecondsPerDay`. These are the values you set, not what is left: every visitor shares what is left, so it would be stale at once.

To account for attachments, count what your pages upload. A document that expired before its message was sent is uploaded again by the SDK, and the upload counts again: see [A document is sent once](documents.md#a-document-is-sent-once).

## Read your usage

**In the Console.** The **Usage** screen shows the monthly limit with the used and the remaining tokens of this month. It opens on the service's UTC month and follows it on **Refresh** until you choose a month. When the service cannot give its month, the screen uses the browser's clock. **Group by** sets the time bucket: _Hour_, _Day_ (the default) or _Week_ cover the month you choose (the service's month or one of the 11 months before it), and _Month_ covers a UTC year (the service's year or one of the 2 years before it). For this period, cards show the total tokens, the cached input tokens, the dictated seconds and the estimated cost, and a bar chart shows the tokens or the estimated cost of each bucket, with every bucket of the period on the axis. Hover a bar, or focus the chart and use the arrow keys, to see its input, cached input, output and total tokens, its dictated seconds, its estimated cost and, when it has some, its estimated calls. A week starts on Monday. Under the chart, a table shows the same figures per Assistant and model. Cached input is the part of the input that the model read from its cache: it is included in the input and the total tokens, and costs the cached rate. When some calls of the period ended without a usage report, the screen says how many calls the service estimated, and a row with estimated calls says so under its total tokens. A cost shows `≥ $X` when some calls used a model that is no longer offered, and `—` when none of its cost is known. A dictation row shows _Not priced_, and a deleted Assistant shows with the start of its ID.

**Over the API**, with any key:

```ts
export interface TokenBudget {
  limit: number;
  usedTokens: number;
  heldTokens: number;
  remainingTokens: number;
  resetsAt: string;
}

export interface Usage {
  month: string;
  organization: { monthlyTokenLimit: number; usedTokens: number; remainingTokens: number };
  assistants: { assistantID: string; inputTokens: number; cachedInputTokens: number; outputTokens: number; dictatedSeconds: number }[];
  assistantBudgets: { assistantID: string; day: TokenBudget | null; month: TokenBudget | null; concurrentTurns: { limit: number; running: number } | null; organizationBindsFirst: boolean }[];
  unavailableAssistantBudgets: string[];
}

export async function readUsage(server: ServerClient): Promise<Usage> {
  return call<Usage>(server, { method: "GET", path: "/v1/usage" }, 200);
}
```

- The numbers are for the current UTC month.
- `remainingTokens` also leaves out what the Turns running now may use.
- A restricted key sees the Organization's totals and the rows of its own Assistants.
- `assistantBudgets` has one row for each Assistant that sets a token cap or `concurrentTurns`. `day` and `month` are `null` without that cap. `usedTokens` is what ended this UTC day or month, `heldTokens` what the Turns and titles in progress hold, with the holds of Turns that a restart stopped until they expire, and `resetsAt` the end of the window. `running` counts the Turns that run on the Assistant now. `organizationBindsFirst` is `true` when the Organization has no more tokens left this month than the tightest token cap of the Assistant still leaves (its `remainingTokens`): the Console marks it _Organization limit binds first_.
- `unavailableAssistantBudgets` lists the IDs of the Assistants whose stored document failed its integrity check. Their caps are unknown and they have no row in `assistantBudgets`, but their tokens still count in the totals. Tell Wisp.

A simple alert: read the usage once an hour, and warn your team when `remainingTokens` is under a fifth of `monthlyTokenLimit`.

## Read a usage report

`GET /v1/usage/report?from=YYYY-MM-DD&to=YYYY-MM-DD&granularity=day` gives the usage of a period, with any key or as a Member:

```ts
export interface UsageReportTotals {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  dictatedSeconds: number;
  records: number;
  estimatedRecords: number;
  unpricedRecords: number;
  costUSD: number;
}

export interface UsageReport {
  from: string;
  to: string;
  granularity: "hour" | "day" | "week" | "month";
  organization: UsageReportTotals;
  rows: (UsageReportTotals & { bucket: string; assistantID: string; modelID: string })[];
}

export async function readUsageReport(server: ServerClient, from: string, to: string): Promise<UsageReport> {
  const query = new URLSearchParams({ from, to, granularity: "day" });
  return call<UsageReport>(server, { method: "GET", path: `/v1/usage/report?${query}` }, 200);
}
```

- The period is in UTC, from the start of `from` to the end of `to`. It is at most 366 days, or 31 days by `hour`. An invalid or too long period is refused with `invalidRequest` and the field that is wrong.
- `granularity` is `hour`, `day` (the default), `week` (from Monday) or `month`. `bucket` is the start of the hour, day, week or month: `2026-03-02`, or `2026-03-02T10:00:00Z` by hour. The first week or month can start before `from`, and the last one can end after `to`, but they hold only the usage of the period.
- There is one row per bucket, Assistant and model. An Assistant that changed model in the period has one row per model.
- A record is one model call, one clip dictation, or the part of a realtime dictation in one clock hour. An estimated record is a call that ended without a usage report, whose tokens the service estimated. Estimated tokens are counted and priced like the others.
- `costUSD` is the cost of the tokens, at today's price of the row's model in `GET /v1/models`, with cached input at the cached rate. A model that is no longer in the catalogue has no price: its records count in `unpricedRecords` and add nothing to `costUSD`. When `unpricedRecords` is above 0, `costUSD` is a lower bound. Dictation is not priced and costs 0.
- A restricted key sees the Organization's totals and the rows of its own Assistants.

## Read the usage of End Users and usage groups

`POST /v1/usage/end-users` gives the usage of the End Users and [usage groups](session-tokens.md#usage-groups) that you name. It takes an API key only:

```ts
export type EndUserUsageRow = UsageReportTotals & ({ endUserID: string } | { usageGroupID: string }) & { bucket: string; assistantID: string; modelID: string };

export interface EndUserUsageReport {
  from: string;
  to: string;
  granularity: "hour" | "day" | "week" | "month";
  rows: EndUserUsageRow[];
}

export async function readGroupUsage(server: ServerClient, usageGroupIDs: string[], from: string, to: string): Promise<EndUserUsageReport> {
  return call<EndUserUsageReport>(server, { method: "POST", path: "/v1/usage/end-users", body: { from, to, granularity: "month", usageGroupIDs } }, 200);
}
```

- The body is `{ from, to, granularity?, endUserIDs?, usageGroupIDs? }`. Name 1 to 100 IDs in all, and each ID once per list. The period has the rules of the usage report.
- There is one row per ID, bucket, Assistant and model that has usage, in the order of your IDs: the End Users first, then the groups. An ID without usage in the period has no row.
- The totals and `costUSD` are those of the usage report.
- When you name an End User and their group, a Turn of that End User counts in both rows.
- Usage counted before its tokens had a group is in no group.
- The service hashes your IDs as it does when it mints a token, and compares the hashes. No hash, and no ID that you did not name, leaves the service.
- A restricted key sees the rows of its own Assistants. A Member cannot use this route, because the Console never handles End User IDs. `POST /v1/usage-groups/report` takes `{ from, to, granularity?, usageGroupIDs }` and gives the same rows for groups only, to API keys and Members.

## Limit usage groups

A [usage group](session-tokens.md#usage-groups) is often one account of your product: its members are End Users. Its limit counts the tokens of the group on every Assistant of the Organization, for the UTC month.

- **The default limit** applies to each group that has no limit of its own. Without a default, such a group has no group limit, and only the Organization's limit applies.
- **The limit of one group** replaces the default for that group. Set it to follow the plan of the account.
- **0** refuses every Turn of the group. Use it to stop an account that does not pay.
- **A token without a usage group** has no group limit. To refuse such tokens, require a usage group: the service then refuses to mint a token without one (400 with `issues` on `usageGroupID`), and answers a token made before without one with 401 `tokenExpired`, so the browser SDK gets a new token from your backend.
- The check counts the tokens used this month and the tokens held by the Turns that run now. A Turn starts when the total is under the limit, so its own tokens can take the group past the limit. The next Turn is refused.
- A change takes effect at the next Turn.

```ts
export interface UsageGroupState {
  usageGroupID: string;
  monthlyTokenLimit: number | null;
  limitSource: "group" | "default" | "none";
  usedTokens: number;
  heldTokens: number;
  remainingTokens: number | null;
}

export async function setUsageGroupPolicy(server: ServerClient, defaultMonthlyTokenLimit: number | null, required: boolean): Promise<void> {
  await call(server, { method: "PUT", path: "/v1/usage-groups/policy", body: { defaultMonthlyTokenLimit, required } }, 200);
}

export async function setUsageGroupLimit(server: ServerClient, usageGroupID: string, monthlyTokenLimit: number | null): Promise<UsageGroupState[]> {
  const answer = await call<{ month: string; groups: UsageGroupState[] }>(server, { method: "PUT", path: "/v1/usage-groups/limit", body: { usageGroupID, monthlyTokenLimit } }, 200);
  return answer.groups;
}

export async function readUsageGroups(server: ServerClient, usageGroupIDs: string[]): Promise<UsageGroupState[]> {
  const answer = await call<{ month: string; groups: UsageGroupState[] }>(server, { method: "POST", path: "/v1/usage-groups/read", body: { usageGroupIDs } }, 200);
  return answer.groups;
}
```

- `GET /v1/usage-groups/policy` gives `{ defaultMonthlyTokenLimit, required }`. `PUT` sets both. A limit is a whole number from 0 to 1,000,000,000,000, or `null` for none.
- `PUT /v1/usage-groups/limit` sets the limit of one group, or removes it with `null` so that the default applies again. It answers like `read` for that group.
- `POST /v1/usage-groups/read` takes 1 to 100 IDs, each once, and gives their state in the order of your IDs, with the UTC `month`. `usedTokens` counts the settled tokens of the month and `heldTokens` the tokens of the Turns that run now. `remainingTokens` is the limit less both, or `null` without a limit.
- The group ID always goes in the body, never in the URL. The service keeps only its keyed hash, so it cannot list your groups: keep the list on your side.
- A restricted key cannot use these routes, except `GET /v1/usage-groups/policy`, because a group spans Assistants. Every approved Member can use them in the Console.
- An older browser SDK does not know `usageGroupMonth` and reports a `protocolError`. Deploy your pages with the current SDK before you set a group limit.

**In the Console.** On the **Usage** screen, open **Show**, type the exact ID of a group and press Enter. You see its limit, its used and remaining tokens this month, and its usage per hour, day, week or month. **Change limit** sets its own limit, or gives it back the default. **Show** → **Usage group settings** sets the default limit and whether a usage group is required.

## Prices

`GET /v1/models` gives each model's price per million tokens, for input, cached input and output. The Console shows it in the **Model** field. The usage report uses these prices for its costs.
