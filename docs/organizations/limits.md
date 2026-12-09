---
description: "Every number in one place: the bounds of messages, Client Tools, images, dictation, Assistants, the Knowledge Base, keys and history."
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
| One Contextual Update | 4 KB |
| Contextual Updates in one call | 10 |
| Contextual Updates the model sees | The latest 10 |

## Client Tools

| What | Bound |
|---|---|
| Client Tools per Assistant | 128 |
| Calls in one round | 16 |
| Rounds per message | 8 |
| One result | 32 KB as JSON. A longer one is cut |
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

## Session Tokens

| What | Bound |
|---|---|
| Lifetime | 15 minutes. The SDK renews it 2 minutes before it expires |
| End User ID | 1 to 256 characters |
| Prompt Variables of one token | 8 KB together |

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
