---
description: "Every number in one place: the bounds of messages, Client Tools, images, documents, dictation, Assistants, the Knowledge Base, keys and history."
sidebar_label: "Limits"
---

# Limits

Every fixed bound of the service. The usage limits that you set yourself are in [Usage and limits](usage-and-limits.md).

## Messages and Turns

| What | Bound |
|---|---|
| Text of one message | 16 KB |
| One Turn | 5 minutes |
| Turns at once per End User | Your Assistant's `concurrentTurnsPerEndUser`, 1 to 100 |
| Turns at once on the whole Assistant | Your Assistant's `concurrentTurns`, 1 to 10,000, when you set it |
| One Contextual Update | 4 KB |
| Contextual Updates in one call | 10 |
| Contextual Updates the model sees | The latest 10 |

## Client Tools

| What | Bound |
|---|---|
| Client Tools per Assistant | 128 |
| Calls in one round | 64, or 16 with an older SDK that runs every handler at once |
| Rounds per message | 8 |
| One result | 32 KB as JSON, or, in a round of more than 16 calls, 512 KB divided by the number of calls. A longer one is cut |
| Timeout of a call | 1 to 120 seconds, 30 by default |
| Schema of one tool's parameters | 16 KB, 64 levels deep |

## Images and dictation

| What | Bound |
|---|---|
| Image formats | JPEG, PNG, WEBP |
| One image | Up to 10 MB. 2 MB by default |
| Images per message | Up to 20. 5 by default |
| Image data per message | At most 16 MB once encoded: `imagesPerMessage` × `imageBytes` must fit, for example 5 × 2 MB or 1 × 10 MB |
| Dictation clip | 0.5 seconds to 2 minutes, at most 4 MB |
| Dictations at once per End User | 1 |
| Dictation seconds per Assistant per UTC day | Your Assistant's `dictationSecondsPerDay`, 1 to 86,400, when you set it |
| Room of a realtime dictation | 2,048 to 16,384 bytes of UTF-8. Below 2,048, the dictation is a clip |
| End of a realtime dictation | About 35 seconds after the last new text, or when its text nears the room |
| Realtime starts | 6 in a row per End User, then 1 every 10 seconds; 120 in a row per Organization, then 2 a second; 600 in a row for all Organizations, then 10 a second. An Assistant without a backend also has its own limit, checked first: 12 in a row for all its visitors, then 1 every 5 seconds. It bounds that Assistant's share of the Organization's and the service's starts, and does not isolate them |
| Live realtime dictations | 1.7 MB each from a quarter of the service's memory, one Organization at most an eighth of it: see [Capacity](dictation.md#capacity) |

## Documents

| What | Bound |
|---|---|
| Document formats | PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), UTF-8 text |
| One document | Up to 25 MB. 10 MB by default (`documentBytes`) |
| Documents per message | Up to 10. 5 by default (`documentsPerMessage`) |
| Text read from one document | 400,000 characters and 1,000 pages, sheets or slides |
| Documents in one model request | 2 MB of text |
| Documents not yet sent per End User | 20 |
| Documents per End User being read, and being read or waiting | 1, and 2 |
| PDF and Office files of one Assistant being read or waiting | Your Assistant's `concurrentDocumentReads`, 1 to 5, when you set it |
| Attachment bytes per Assistant per UTC day | Your Assistant's `attachmentBytesPerDay`, 1 byte to 10 GiB, when you set it. Images count too |
| A document no message sent | Deleted after 15 minutes |

See [Documents](documents.md).

## Session Tokens

| What | Bound |
|---|---|
| Lifetime | 15 minutes. The SDK renews it 2 minutes before it expires |
| End User ID | 1 to 256 characters |
| Usage group ID | 1 to 256 characters |
| Prompt Variables of one token | 8 KB together |

### Public Session Tokens

An Assistant without a backend mints its Session Tokens on a public route. The service limits that route with three buckets. A mint past one of them gets 429 `sessionTokensBusy` with `Retry-After`, and the SDK sends no mint before that time.

| Bucket | Rate | Burst |
|---|---|---|
| Each encrypted channel, which is one SDK client | 1 token a second | 5 |
| The route, for every Assistant without a backend together | 100 tokens a second | 200 |
| Each Assistant, renewals included | 2 tokens a second | 120 |

Anyone can make a Browser Key. A script that mints at the rate of a bucket keeps that bucket empty while it runs. The buckets protect your budgets, not the availability of one Assistant. See [What allowed origins do not stop](static-sites.md#what-allowed-origins-do-not-stop).

## Assistants

| What | Bound |
|---|---|
| The whole document | 256 KB |
| Name | 1 to 100 characters |
| Prompt template | 32 KB |
| Prompt Variables | 50 |
| Allowed origins | 50 |
| Retention | 15 minutes to about 10 years |
| Tokens per End User per day | 1 to 1,000,000,000 |

## Assistant-wide caps

These caps count every End User and every Browser Key of one Assistant together. Each one is optional on an Assistant with a backend. See [Assistant-wide caps](usage-and-limits.md#assistant-wide-caps).

| Field of `limits` | What it caps | Bound | On an Assistant without a backend |
|---|---|---|---|
| `tokensPerDay` | The tokens of the Assistant in one UTC day | 1 to 1,000,000,000,000 | Required |
| `tokensPerMonth` | The tokens of the Assistant in one UTC month | 1 to 1,000,000,000,000 | Required |
| `concurrentTurns` | The Turns that run at once on the Assistant | 1 to 10,000 | Required |
| `attachmentBytesPerDay` | The bytes of document uploads and message images in one UTC day | 1 byte to 10 GiB (10,737,418,240 bytes) | Required when `imagesPerMessage` or `documentsPerMessage` is above 0 |
| `concurrentDocumentReads` | The PDF and Office files that are being read or wait for a reader. Plain text is not counted | 1 to 5, so that one Assistant always leaves a place of the 6 of its Organization | Required when `documentsPerMessage` is above 0 |
| `dictationSecondsPerDay` | The seconds of clips and realtime dictations in one UTC day | 1 to 86,400 | Required when dictation is on |

`imagesPerMessage` and `documentsPerMessage` are 5 by default. A text-only Assistant without a backend sets both to 0.

## Knowledge Base

| What | Bound |
|---|---|
| File formats | Plain text, Markdown, HTML |
| One file | 5 MB (5,242,880 bytes) |
| Files per Assistant | 1,000 |
| All files of an Assistant | 50 MB |
| Passages given to the model per message | 10 |

## Keys and Members

| What | Bound |
|---|---|
| Pending API key requests | 20 per Organization |
| A pending API key request | Expires after 24 hours |
| Passkeys | 10 per Organization |
| An Organization request that Wisp has not approved | Deleted after 30 days |

## History

| What | Bound |
|---|---|
| Conversations per page of `listConversations` | 20 |
| Conversations per page of the backend search | 1 to 100, 50 by default |
| Backups | 7 days |

## Availability

While the service is updated, requests can end `unavailable` for a few minutes. The next request tries again.
