---
description: "The three usage limits, what counts as usage, what happens when a limit is reached, and how to read this month's usage."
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

**In the Console.** The **Usage** screen shows this month's input, output and total tokens per Assistant, with the monthly limit, the used and the remaining tokens.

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

## Prices

`GET /v1/models` gives each model's price per million tokens, for input, cached input and output. The Console shows it in the **Model** field.
