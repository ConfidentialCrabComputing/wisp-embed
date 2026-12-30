---
description: "Reference of the Assistant document: every field with its bounds, and the JSON Schema subset accepted for Client Tool parameters."
sidebar_label: "Assistant document"
---

# Assistant document

An Assistant is one JSON document. `POST /v1/assistants` creates it, and `PUT /v1/assistants/{assistantID}` replaces the whole of it. The Console's editor writes the same document. The guide is [Assistants](assistants.md).

```json
{
  "name": "help-staging",
  "prompt": { "template": "You help {{firstName}} use the Acme project tracker.", "variables": ["firstName"] },
  "model": "deepseek-v4-1-flash",
  "limits": { "tokensPerEndUserPerDay": 100000, "concurrentTurnsPerEndUser": 1, "imageBytes": 2097152, "imagesPerMessage": 5 },
  "retentionMinutes": 60,
  "allowedOrigins": ["https://staging.example.com"],
  "dictation": false,
  "clientTools": [{ "name": "createTask", "description": "…", "parameters": { "type": "object", "properties": {} }, "timeoutSeconds": 30 }]
}
```

## Fields

| Field | Required | Bounds |
|---|---|---|
| `name` | Yes | 1 to 100 characters |
| `prompt.template` | Yes | 1 character to 32 KB |
| `prompt.variables` | Yes | At most 50 unique camelCase names of at most 64 characters. Every `{{name}}` of the template is listed, and every listed name is used |
| `model` | On replace | An ID from `GET /v1/models`. A new Assistant without one gets the default model |
| `access` | No | `endUser`, `browserKey` or `noBackend`. Default `endUser`. Set at creation and never changed. See [Access](#access) |
| `publicAccess` | `noBackend` only | `true` or `false`. Required on a `noBackend` Assistant, refused on another. See [Access](#access) |
| `limits.tokensPerEndUserPerDay` | Yes | 1 to 1,000,000,000 |
| `limits.concurrentTurnsPerEndUser` | Yes | 1 to 100 |
| `limits.tokensPerDay` | `noBackend` only | 1 to 1,000,000,000,000. The tokens of the whole Assistant, all End Users together, in one UTC day |
| `limits.tokensPerMonth` | `noBackend` only | 1 to 1,000,000,000,000. The tokens of the whole Assistant in one UTC month |
| `limits.concurrentTurns` | `noBackend` only | 1 to 10,000. The Turns that run at the same time on the whole Assistant |
| `limits.imageBytes` | No | 1 byte to 10 MB. Default 2 MB |
| `limits.imagesPerMessage` | No | 0 to 20. Default 5. 0 accepts no image. `imagesPerMessage` × `imageBytes` must stay within 16 MB once encoded, for example 5 × 2 MB or 1 × 10 MB |
| `limits.documentBytes` | No | 1 byte to 25 MB. Default 10 MB. See [Documents](documents.md) |
| `limits.documentsPerMessage` | No | 0 to 10. Default 5. 0 accepts no document |
| `limits.attachmentBytesPerDay` | `noBackend` with images or documents | 1 byte to 10 GiB. The bytes of the document uploads and message images of the whole Assistant in one UTC day |
| `limits.concurrentDocumentReads` | `noBackend` with documents | 1 to 5. The PDF and Office reads that run or wait at the same time on the whole Assistant |
| `limits.dictationSecondsPerDay` | `noBackend` with dictation | 1 to 86,400. The seconds of audio that the whole Assistant transcribes in one UTC day. See [Dictation](dictation.md) |
| `retentionMinutes` | Yes | 15 to 5,256,000 (about 10 years). Never 0 |
| `allowedOrigins` | Yes | At most 50 unique origins, each exactly `https://host[:port]`. `http://` only on localhost |
| `dictation` | Yes | `true` or `false` |
| `realtimeDictation` | No | `true` or `false`. Default `false`. `true` needs `dictation: true`. See [Dictation](dictation.md#follow-the-text-live) |
| `cancelOnDisconnect` | No | `true` or `false`. Default `false`: a Turn runs to its end when the page goes away. With `true`, when the browser closes the stream of a running Turn, the Turn goes on for 5 seconds. Each read of the Conversation that names the Turn as running renews these 5 seconds. When they run out, the service cancels the Turn as Stop does: the Turn ends with a `turnFailed` entry whose reason is `cancelled`. A round that waits for Client Tool results runs no Turn, so it is not cancelled |
| `clientTools` | No | At most 128. Default `[]` |

The whole document is at most 256 KB. No text may contain a NUL character. A slot written `{{ name }}` with spaces, or `{{{name}}}`, is refused.

The six limits of the whole Assistant are optional with a backend. When you set one, it applies in every access mode, and all End Users of the Assistant share it.

## Access

`access` says who mints the Session Tokens and who holds each Conversation. The guide is [Choose the access mode](assistants.md#choose-the-access-mode).

- **It is set at creation.** A replace that omits it keeps the stored mode, except when the stored document failed its integrity check (`storedDataIntegrity`): such a replace repairs the Assistant as `endUser`, so name the mode when you repair one. A replace that names another mode gets 409 `accessModeImmutable`.
- **A `browserKey` Assistant** has the rules of an `endUser` one: Prompt Variables, usage groups and the limits per End User. It has no `publicAccess`.
- **A `noBackend` Assistant** needs `publicAccess`, `limits.tokensPerDay`, `limits.tokensPerMonth`, `limits.concurrentTurns` and at least one allowed origin. It has no Prompt Variables: `prompt.variables` is empty.
- **Attachments and dictation without a backend.** A `noBackend` Assistant takes images or documents only with `limits.attachmentBytesPerDay`, documents only with `limits.concurrentDocumentReads`, and dictation only with `limits.dictationSecondsPerDay`. `imagesPerMessage` and `documentsPerMessage` are 5 by default, so for text only set both to 0.
- **`publicAccess` on a replace.** A replace that omits it keeps the stored value. That replace is written only while the Assistant is unchanged since the service read it, so it can get 409 `assistantChanged` without `ifUpdatedAt`. To change `publicAccess` alone, use `PUT /v1/assistants/{assistantID}/public-access`: see [Backend API](api.md#assistants).
- **The dry run**, `POST /v1/assistants/check`, knows no stored Assistant. It checks the access rules only when the document names `access`. To check a `noBackend` document, send `access` and `publicAccess` together. `publicAccess` without `access` gets 400.

## Client Tools

| Field | Bounds |
|---|---|
| `name` | 1 to 64 characters of `A-Za-z0-9_-`, unique in the Assistant |
| `description` | 1 to 1,024 characters |
| `parameters` | A JSON Schema (draft 2020-12) whose `type` is `"object"`, at most 16 KB and 64 levels deep |
| `timeoutSeconds` | 1 to 120. Default 30 |

Every call's arguments are checked against `parameters`, so only a part of JSON Schema is accepted:

- **Refused keywords:** `$ref`, `$dynamicRef`, `$recursiveRef`, `$dynamicAnchor`, `$recursiveAnchor`, `uniqueItems`, `contains`, `patternProperties`, `unevaluatedProperties` and `$async`. Write the schema out in full.
- **`const` and `enum`** hold scalars only, no objects or arrays.
- **`pattern`** uses RE2 syntax: no backreferences and no lookarounds, and `\x{XXXX}` instead of `\uXXXX`. Keep patterns simple: a counted repetition such as `{0,1000}` is expensive, and all patterns of an Assistant share one budget.
- **`format`** is not checked.
- **An unknown keyword is ignored**, a misspelled one included. Check your spelling: `minimun` does nothing.

## Refusals

An invalid document gets 400 `invalidRequest` with `issues: [{ path, message }]`. Each issue names the field at fault and never repeats its value. A `noBackend` document that breaks a rule of [Access](#access) gets the same, with an issue on the missing field.

| Status | Code | Meaning |
|---|---|---|
| 409 | `accessModeImmutable` | A replace names another `access` than the stored one |
| 409 | `assistantChanged` | The Assistant changed since `ifUpdatedAt`, or since the service read it to keep `publicAccess`. Nothing is saved |

## When a saved change takes effect

| What changed | When it applies |
|---|---|
| Prompt, model, Client Tools, limits | From the next Turn, in running Conversations too |
| Allowed origins, dictation, realtime dictation | From the next request of the browser. Turning dictation or realtime dictation off also ends the running realtime dictations of the Assistant (`assistantChanged`), and removing an origin ends their text events to that origin |
| Retention | At the next retention sweep, within about a minute, for existing Conversations too |
| `publicAccess` | From the next request. Off, no page gets a new Session Token, and a token already issued starts no new work. It still lists, reads and deletes Conversations and stops a running Turn until it expires, at most 15 minutes later. A Turn already admitted runs to its end. Suspension ends the running realtime dictations of the Assistant |
| `limits.dictationSecondsPerDay` | From the next dictation. A realtime dictation keeps the allowance it started with |
