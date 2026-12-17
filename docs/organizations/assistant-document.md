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
  "model": "qwen3-8-27b",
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
| `limits.tokensPerEndUserPerDay` | Yes | 1 to 1,000,000,000 |
| `limits.concurrentTurnsPerEndUser` | Yes | 1 to 100 |
| `limits.tokensPerDay` | No | 1 to 1,000,000,000,000. The tokens of all End Users of the Assistant per UTC day. Absent is no limit. See [Cap an Assistant](usage-and-limits.md#cap-an-assistant) |
| `limits.tokensPerMonth` | No | 1 to 1,000,000,000,000. The tokens of all End Users of the Assistant per UTC month. Absent is no limit |
| `limits.concurrentTurns` | No | 1 to 10,000. The Turns that run at once on the Assistant, for all End Users. Absent is no limit |
| `limits.imageBytes` | No | 1 byte to 10 MB. Default 2 MB |
| `limits.imagesPerMessage` | No | 0 to 20. Default 5. 0 accepts no image. `imagesPerMessage` × `imageBytes` must stay within 16 MB once encoded, for example 5 × 2 MB or 1 × 10 MB |
| `limits.documentBytes` | No | 1 byte to 25 MB. Default 10 MB. See [Documents](documents.md) |
| `limits.documentsPerMessage` | No | 0 to 10. Default 5. 0 accepts no document |
| `retentionMinutes` | Yes | 15 to 5,256,000 (about 10 years). Never 0 |
| `allowedOrigins` | Yes | At most 50 unique origins, each exactly `https://host[:port]`. `http://` only on localhost |
| `dictation` | Yes | `true` or `false` |
| `realtimeDictation` | No | `true` or `false`. Default `false`. `true` needs `dictation: true`. See [Dictation](dictation.md#follow-the-text-live) |
| `clientTools` | No | At most 128. Default `[]` |

The whole document is at most 256 KB. No text may contain a NUL character. A slot written `{{ name }}` with spaces, or `{{{name}}}`, is refused.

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

An invalid document gets 400 `invalidRequest` with `issues: [{ path, message }]`. Each issue names the field at fault and never repeats its value.

## When a saved change takes effect

| What changed | When it applies |
|---|---|
| Prompt, model, Client Tools, limits | From the next Turn, in running Conversations too |
| Allowed origins, dictation, realtime dictation | From the next request of the browser. Turning dictation or realtime dictation off also ends the running realtime dictations of the Assistant (`assistantChanged`), and removing an origin ends their text events to that origin |
| Retention | At the next retention sweep, within about a minute, for existing Conversations too |
