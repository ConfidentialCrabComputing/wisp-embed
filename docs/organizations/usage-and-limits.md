---
description: "The three usage limits, what counts as usage, what happens when a limit is reached, and how to read your usage and its cost per day."
sidebar_label: "Usage and limits"
---

# Usage and limits

Usage is counted in tokens: the text that goes to the model and the text that comes back. Three limits bound it.

| Limit | Who sets it | Resets |
|---|---|---|
| **Monthly tokens of the Organization** | Wisp, when it approves the Organization. Ask Wisp to change it | At the start of each UTC month |
| **Tokens per End User per day** | You, on each Assistant | At UTC midnight |
| **Concurrent Turns per End User** | You, on each Assistant | When a running Turn ends |

The daily limit keeps one user from spending the whole month. The concurrency limit keeps one user from running many answers at once: 1 fits most products.

## What counts

- Every Turn: the prompt, the history that is sent, Knowledge Base passages, tool results, images, and the answer.
- The short title that the model writes for a new Conversation.
- Not dictation: its seconds are reported apart and count against no token limit.

A long Conversation costs more per message, because its history is sent each time.

## When a limit is reached

The refused message is not stored and uses no tokens. The send resolves with `{ status: "limit", scope, retryAt }`, and the status becomes `limit`.

| `scope` | Which limit | `retryAt` |
|---|---|---|
| `endUserDay` | Tokens per End User per day | The next UTC midnight |
| `organizationMonth` | The Organization's monthly tokens | The start of the next UTC month |
| `concurrentTurns` | Concurrent Turns per End User | Five seconds later |

Tell the End User when to come back, and disable Send until `retryAt`. For `organizationMonth`, every user of every Assistant is stopped: watch your usage so that it does not happen.

## Read your usage

**In the Console.** The **Usage** screen shows the monthly limit with the used and the remaining tokens of this month. It opens on the service's UTC month and follows it on **Refresh** until you choose a month. When the service cannot give its month, the screen uses the browser's clock. **Group by** sets the time bucket: _Hour_, _Day_ (the default) or _Week_ cover the month you choose (the service's month or one of the 11 months before it), and _Month_ covers a UTC year (the service's year or one of the 2 years before it). For this period, a bar chart shows the tokens or the estimated cost of each bucket, with every bucket of the period on the axis. Hover a bar, or focus the chart and use the arrow keys, to see its input, output and total tokens, its dictated seconds and its estimated cost. A week starts on Monday. Under the chart, a table shows the same figures per Assistant and model. A cost shows `≥ $X` when some calls used a model that is no longer offered, and `—` when none of its cost is known. A dictation row shows _Not priced_, and a deleted Assistant shows with the start of its ID.

**Over the API**, with any key:

```ts
export interface Usage {
  month: string;
  organization: { monthlyTokenLimit: number; usedTokens: number; remainingTokens: number };
  assistants: { assistantID: string; inputTokens: number; cachedInputTokens: number; outputTokens: number; dictatedSeconds: number }[];
}

export async function readUsage(server: ServerClient): Promise<Usage> {
  return call<Usage>(server, { method: "GET", path: "/v1/usage" }, 200);
}
```

- The numbers are for the current UTC month.
- `remainingTokens` also leaves out what the Turns running now may use.
- A restricted key sees the Organization's totals and the rows of its own Assistants.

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
- A record is one model call or one dictation. An estimated record is a call that ended without a usage report, whose tokens the service estimated. Estimated tokens are counted and priced like the others.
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
- A restricted key sees the rows of its own Assistants. A Member cannot use this route, because the Console never handles End User IDs.

## Prices

`GET /v1/models` gives each model's price per million tokens, for input, cached input and output. The Console shows it in the **Model** field. The usage report uses these prices for its costs.
