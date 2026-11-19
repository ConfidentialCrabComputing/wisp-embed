# Wisp Embed service

Organizations, their API keys and their Assistants (ticket 10), the model catalogue (ticket 11), Session Tokens with Prompt Variables and allowed origins (ticket 12), stored Conversations and End User history (ticket 13), encryption at rest (ticket 14), the Client Tool round trip (ticket 15), dropped, timed-out and interrupted calls (ticket 16), request assembly (ticket 17), images in messages (ticket 18), limits and the usage ledger (ticket 19), retention (ticket 20), and one streamed Turn per request (ticket 09).

## Operator

Sign-up is closed. Only Wisp's Operator creates an Organization, with the `x-wisp-operator-token` header set to `OPERATOR_TOKEN`. When `OPERATOR_TOKEN` is unset, these routes answer 401.

| Route | Body | Answer |
|---|---|---|
| `POST /v1/operator/organizations` | `{name, monthlyTokenLimit}` | 201: the Organization and its `bootstrapKey`, whose `key` is shown only here |
| `PUT /v1/operator/organizations/{organizationID}/monthly-token-limit` | `{monthlyTokenLimit}` | 200: the Organization |
| `GET /v1/operator/usage?month=YYYY-MM` | | 200 `{month, rows: [{organizationID, assistantID, modelID, inputTokens, cachedInputTokens, outputTokens, records, estimatedRecords}]}`, the current UTC month by default |

The Organization uses its bootstrap key to create its own keys, then revokes it. The service refuses to revoke the Organization's last key that reaches every Assistant, so an Organization cannot lock itself out.

## Organization backend

Every route takes `Authorization: Bearer wek_…`. A missing, unknown, revoked or wrong key gets the same 401.

These routes carry prompts, so ADR 0001 puts them behind the encrypted channel (ticket 21). Until then they are plain HTTP, like the rest of this service, which must not be deployed.

| Route | Answer |
|---|---|
| `POST /v1/assistants` | 201 `{assistantID, createdAt, updatedAt, document, modelWithdrawal}` |
| `GET /v1/assistants` | `{assistants: [...]}`, only those the key reaches |
| `GET /v1/assistants/{assistantID}` | the Assistant |
| `PUT /v1/assistants/{assistantID}` | the whole document replaced |
| `DELETE /v1/assistants/{assistantID}` | 204 |
| `POST /v1/api-keys` `{name, assistantIDs?}` | 201: the key's metadata and its `key`, shown only here |
| `GET /v1/api-keys` | `{apiKeys: [{keyID, name, assistantIDs, createdAt, lastUsedAt}]}` |
| `GET /v1/usage` | this UTC month: `{month, organization: {monthlyTokenLimit, usedTokens, remainingTokens}, assistants: [{assistantID, inputTokens, cachedInputTokens, outputTokens}]}`. `remainingTokens` also leaves out what Turns in flight hold. Every key sees the Organization's totals; a key limited to some Assistants sees only their rows |
| `DELETE /v1/api-keys/{keyID}` | 204: the key is refused from its next request on. 409 for the Organization's last key that reaches every Assistant. |
| `GET /v1/models` | `{models: [{modelID, label, default, images, price, regions}]}`, for any key |
| `POST /v1/assistants/{assistantID}/session-tokens` `{endUserID, promptVariables?}` | 201 `{token, expiresAt, expiresIn}`, for a key that reaches the Assistant |

- A key with `assistantIDs` reaches only those Assistants. Without them, it reaches all of the Organization's Assistants.
- Only a key that reaches all Assistants may create Assistants and create, list or revoke keys. A limited key gets 403.
- An Assistant of another Organization, outside the key's list, or unknown gets the same 404.
- An invalid body gets 400 `{error: "invalidRequest", issues: [{path, message}]}`. An issue names the field at fault and never repeats its value.
- A document body is at most 256 KB, every other body 64 KB. No text may contain a NUL character.

The document, validated whole on every create and replace:

```json
{
  "name": "dashboard-staging",
  "prompt": { "template": "You help someone on the {{plan}} plan.", "variables": ["plan"] },
  "model": "qwen3-8-27b",
  "limits": { "tokensPerEndUserPerDay": 100000, "concurrentTurnsPerEndUser": 2, "imageBytes": 2097152, "imagesPerMessage": 5 },
  "retentionMinutes": 60,
  "allowedOrigins": ["https://app.example.com"],
  "dictation": false,
  "clientTools": [
    {
      "name": "getBalance",
      "description": "Reads the balance in one currency",
      "parameters": { "type": "object", "properties": { "currency": { "type": "string" } }, "required": ["currency"] },
      "timeoutSeconds": 30
    }
  ]
}
```

- **`prompt`:**
  - Each `{{variable}}` of the template is declared, and each declared variable appears in it.
  - A `{{` that is not exactly one slot, such as `{{ plan }}` or `{{{plan}}}`, is refused.
  - The template is at most 32 KB in UTF-8.
- **`model`:** an id from the model catalogue. A new Assistant without one gets the current default, stored explicitly. A replace must name it.
- **`limits`:**
  - `imageBytes` (2 MB by default, at most 10 MB) and `imagesPerMessage` (5 by default, at most 20, 0 for none) bound each message's images, in the SDK and in the service. The images of the message a Turn answers are always sent, so a message whose request passes wisp-proxy's 20 MB limit fails there (see Images under [Turns](#turns)).
  - **Known risk:** at the maxima, one Turn body is about 270 MB of base64, held in memory several times over while it is checked, sealed and sent. Only `concurrentTurnsPerEndUser` bounds how many run at once, per End User.
  - `tokensPerEndUserPerDay` and `concurrentTurnsPerEndUser` are required and enforced at every Turn (see Limits under [Turns](#turns)).
- **`retentionMinutes`:** required, at least 15 (never zero). A change applies to existing Conversations at the next retention sweep.
- **`allowedOrigins`:** each origin is written exactly as a browser sends it: `https://host[:port]`, or `http://` on localhost.
- **`clientTools`:** at most 128, `[]` by default.
  - `name`: 1 to 64 letters, digits, `_` or `-`, unique in the Assistant.
  - `description`: 1 to 1,024 characters.
  - `parameters`: a JSON Schema (draft 2020-12) whose `type` is `"object"`, at most 16 KB and 64 levels, checked against the meta-schema when the Assistant is saved. Every call's arguments are checked against it, so only a subset whose cost stays bounded is accepted: no `$ref`, `$dynamicRef`, `$recursiveRef`, `$dynamicAnchor`, `$recursiveAnchor`, `uniqueItems`, `contains`, `patternProperties`, `unevaluatedProperties` or `$async` (write the schema out in full), `const` and `enum` hold scalars only, and `pattern` runs on RE2 in linear time: RE2 syntax refuses backreferences, lookarounds and `\uXXXX` escapes (write `\x{XXXX}`), and its `\s` matches ASCII whitespace only. The patterns of all the Assistant's tools compile to at most 50,000 RE2 instructions together: a counted repetition copies what it repeats, so `\p{L}{0,1000}` alone takes about 2,000. `format` is not checked, and a keyword the validator does not know, a misspelling such as `minimun` included, is ignored. Arguments are read through their own properties only. These checks run once the rest of the document is valid, and never when a stored document is read.
  - `timeoutSeconds`: 1 to 120, 30 by default. Each call carries its tool's timeout, and the SDK enforces it.

### Keys

A key is `wek_<keyID>_<secret>`, where the secret is 256 random bits. The database stores only an HMAC-SHA-256 verifier. A key's last use is recorded only when the request passes the access check. The HMAC key is derived from `ROOT_KEY` with HKDF and covers:
- the key id,
- the Organization,
- the Assistant list,
- the secret.

So a database row cannot be forged, moved to another Organization or widened without `ROOT_KEY`.

### Model catalogue

`catalogue.json` lists the models the chat evaluation passed on the service's assembled request (ticket 07b, `evals/chat/results/catalogue-2026-11-19/verdict.json`), in the verdict's order. Its default stays `qwen3-8-27b`, kept on 2026-11-19 although the verdict ranks `kimi-k2-6` first (100 % against 96.8 % on action choice and field filling, at about three times the price and a p95 latency of 4.6 s against 2.9 s). Switching means moving `"default": true` to `kimi-k2-6` and updating the default expected in `tests/productionCatalogue.test.ts`. Each model lists its evaluated providers, with their rates and their region (`null` while the provider publishes none, with the source that says so). A test keeps the file equal to the verdict, apart from that default. `MODEL_CATALOGUE_PATH` points to another file, and the service refuses to start when the file is invalid: no model, a duplicated id, zero or several defaults.

- **Context:** each model has `contextTokens`, the smallest window among its providers in wisp-proxy's registry, larger than `outputTokens`. `outputTokens` (8192, the evaluated `max_tokens`) is reserved for the answer and sent as `max_tokens` on every Turn.

- **`GET /v1/models`:**
  - `price` is one rate per model, in USD per million tokens: the highest among its providers, for input, cached input and output. A provider that publishes no cached rate counts at its input rate, as in the evaluation.
  - `regions` lists each provider's region.
  - `images` says whether every provider of the model reads images.
- **Withdrawn models:**
  - At boot, an Assistant whose model is no longer listed moves to the default. Its responses then carry `modelWithdrawal: {previousModelID, movedAt}`.
  - When the model it was moved to is withdrawn in turn, the notice keeps the model the Organization chose.
  - A replace clears the notice. A Turn on such an Assistant reconciles it first, so a model written by an older instance is never served.

## Session Tokens

The Organization's backend mints a Session Token for one End User of one Assistant with `mintSessionToken` from `@wisp-embed/server/sessionTokens` (or the route above), and hands only the token to its browser. The browser SDK takes a callback that fetches one, never an API key.

- **Format:** the token is opaque, `wst_` + AES-256-GCM over the Organization, Assistant, End User id, Prompt Variables, issue and expiry times. The key is derived from `ROOT_KEY` for this purpose alone. It lives 15 minutes and is checked without the database.
- **Minting:**
  - The End User id is 1 to 256 characters of well-formed Unicode, so no two ids share a hash.
  - Prompt Variables are strings, every name declared by the template, at most 8 KB as serialized JSON.
  - Refusals never repeat a value.
- **Trust assumption (MVP):** an API key mints for any End User id it names. The Organization's backend can therefore act as any of its End Users. Proving the End User's identity to Wisp needs a design the PRD does not have.
- **Prompt Variables at a Turn:** they come only from the token presented for that Turn. The browser cannot set or change them.
  - They reach the model in the tail block after the latest End User message, `Prompt Variables of this conversation, as JSON: {...}`, never in the shared prefix, so a change does not disturb it. Each value is sanitized like third-party text.
  - A declared variable the token lacks is empty, and one the template no longer declares is ignored.
- **The SDK:**
  - It fetches a token before the first Turn and renews it two minutes before expiry, counted from when the browser received it.
  - It checks again before every request, because background tabs delay timers.
  - It retries once after `tokenExpired`. When it cannot get a usable token, it reports `unauthenticated`.

## Conversations

Every browser route below takes `Authorization: Bearer wst_…`. It reaches only the Conversations of the token's Organization, Assistant and End User; anything else gets the same 404 `conversationNotFound`.

| Route | Answer |
|---|---|
| `POST /v1/assistants/{assistantID}/conversations`, optional body `{contextualUpdates}` | 201 `{conversationID, createdAt}` |
| `GET /v1/assistants/{assistantID}/conversations?cursor=` | `{conversations: [{conversationID, title, createdAt, lastMessageAt}], nextCursor?}` |
| `GET /v1/assistants/{assistantID}/conversations/{conversationID}` | `{conversationID, title, createdAt, lastMessageAt, openTurn, entries}` |
| `DELETE /v1/assistants/{assistantID}/conversations/{conversationID}` | 204 |
| `POST /v1/assistants/{assistantID}/conversations/{conversationID}/turns` | the Turn, as server-sent events |
| `POST /v1/assistants/{assistantID}/conversations/{conversationID}/contextual-updates`, body `{contextualUpdates}` | 204 |
| `GET /v1/assistants/{assistantID}/conversations/{conversationID}/images/{sequence}/{position}` | the image's bytes, with its type |
| `GET /v1/assistants/{assistantID}/capabilities` | `{maxMessageBytes, images: {readable, mediaTypes, maxImageBytes, maxImagesPerMessage}}` |

- **Listing:**
  - Newest message first, 20 per page, with an opaque keyset cursor.
  - A Conversation with no message yet is left out.
  - The listing is not a snapshot: a Conversation that gets a new message while you page moves to the top, so refresh from the first page.
- **Entries:** in order, each with its `sequence`, `turnID` and `createdAt`. A partial answer is never stored.
  - `endUserMessage {text, images?: [{mediaType, byteLength}]}`, `assistantMessage {text}` and `turnFailed {reason}`.
  - `toolCalls {text, calls: [{callID, name, arguments, problem?, violations?, timeoutSeconds?}], outstanding}`: a Turn that ended on Client Tool calls, with any text the model wrote before them. `outstanding` is true while the round still waits for its results, so a UI can rebuild its cards.
  - `toolResults {results: [{callID, outcome}]}`: the results Turn that answered the round right before it, in call order, each exactly as the model read it.
- **Contextual Updates:** text the browser adds that the model reads as data and never answers: 1 to 10 non-empty texts of at most 4 KB of UTF-8 each, on creation, beside either kind of Turn, or through their own route, which calls no model. Over 4 KB, more than 10 or empty gets 400, and nothing is stored.
  - A Turn stores them in the transaction that accepts it, so a refused Turn stores none.
  - Every one is kept until the Conversation is deleted; each request carries the latest 10, oldest first, in stored order.
  - They are not in the history a read returns.
- **Images:** JPEG, PNG or WEBP, sent inside the message as `{mediaType, data}`, `data` being canonical base64.
  - Before anything is stored, the service decodes each image strictly, checks the Assistant's count and size limits, and requires a complete file of the declared type, read from its container (`protocol/src/imageHeader.ts`, vendored from the Runtime without GIF; a PNG must end at its `IEND` chunk and a WEBP at its RIFF size, while a JPEG may carry data after its end, as phone photos do). A refused image gets 400 with its issue, and nothing of the Turn is stored. A text-only model refuses every image.
  - History gives each image as `{mediaType, byteLength}`, its position being its index. `GET …/images/{sequence}/{position}` returns its bytes, with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`; anything outside the token's Conversations, or a position no image has, gets 404 `imageNotFound`.
  - **Capabilities:** `readable` tells whether the model a Turn would use (the default when the Assistant's was withdrawn) reads images; when it does not, `maxImagesPerMessage` is 0. `maxMessageBytes` is the 16 KB text limit.
- **Titles:**
  - The first message's opening (60 characters) is the title at once.
  - After the first completed exchange, the model is asked for a 3 to 6 word title in the background, bounded to 30 seconds. It never delays the Turn, and the provisional title stays when that call fails.
- **Storage:** sealed as described in [Encryption at rest](#encryption-at-rest). Every entry row carries its Organization, enforced by a composite foreign key.
- **Retention** (`src/retentionSweep.ts`, migration `008`): a Conversation is deleted, ended or not, once its Assistant's current `retentionMinutes` have passed since its last message, or since its creation when it has none.
  - The last message time moves, on the database clock, with an End User message, tool results (also those stored when a limit refuses their Turn) and each stored outcome (answer, tool round or failure). Reads, listings and Contextual Updates do not move it.
  - The sweep runs at boot and then every `RETENTION_SWEEP_MS` from the start of the previous sweep, or right after it when it ran longer, without waiting for a request and never overlapping; `close()` stops the schedule first and waits for a running sweep. It uses a connection of its own, whose statements PostgreSQL ends after 120 seconds, instead of the requests' 5-second client timeout; the sweep itself gives up on a statement unanswered after 130 seconds, so a connection dropped silently cannot stop the sweeps. It selects the Assistants with a Conversation idle past 15 minutes, reads each one's document just before its deletions, so they use its `retentionMinutes` of that moment, and deletes in batches of 500 with `FOR UPDATE SKIP LOCKED`, so instances never delete a row twice and never wait for each other; rows another sweep holds are left to the next one. It deletes the oldest first; a batch PostgreSQL cancels for its statement timeout is retried at half the size, down to a single Conversation. An Assistant whose deletions still fail is logged and the sweep goes on with the next one; its newer Conversations wait for a later sweep. Entries, images and Contextual Updates go with their Conversation; the usage ledger stays.
  - A sweep logs each outcome it met once under `retention sweep`: `internalError` when it or an Assistant's deletions failed, `storedDataIntegrity` when an Assistant's document could not be opened (its Conversations stay). The next sweep tries again. A successful sweep logs nothing.
  - Listing and deleting a named End User's Conversations with an API key (metadata only) ships with the encrypted channel, #35.

## Encryption at rest

Everything an Organization or an End User writes is sealed inside the service before PostgreSQL sees it.

- **Sealed:**
  - Under the End User's key: every entry (its kind, its Turn and its content, tool calls and results included), every image with its media type, in a row of its own, every Contextual Update, the history start (see Context window under [Turns](#turns)) and the title with its state. The title is sealed from the Conversation's creation, empty until the first message, so even an empty Conversation is bound to its owner, and a Turn authenticates it before writing anything.
  - Under the Organization's key: the Assistant document (its Client Tool definitions included) with its model withdrawal notice, the Organization's name and each API key's name.
- **In the clear:**
  - Organization, Assistant, Conversation and Turn ids, and the keyed End User hash.
  - Timestamps, including the open Turn's lease expiry, and entry positions, which give the message count.
  - The monthly token limit, and each API key's verifier and Assistant list.
  - Each record's length, which for an image gives its size, and the number of images of a message.
  - The usage ledger: for each model call, its Turn, Organization, Assistant, End User hash, model, token counts and time, and the holds of Turns in flight. No content, no cost and no Conversation.
- **Keys:** HKDF-SHA-256 from `ROOT_KEY`, under the salt `wisp-embed/storage-keys/v1` and versioned, length-prefixed labels. There is no key table and no cache: keys are derived for each request, so a restart with the same root reads everything back.
  - **End User hash:** HMAC-SHA-256 over the Organization and the End User id. The same id in two Organizations gets unrelated hashes. The raw id never reaches PostgreSQL, not even as a query parameter.
  - **End User key:** one per Organization and End User hash.
  - **Organization key:** one per Organization.
- **Format:** AES-256-GCM, stored as `version (1 byte) | nonce (12, random) | tag (16) | ciphertext`. The associated data binds the format version, the purpose and the record's identity:
  - an entry: the Organization, Assistant, End User hash, Conversation and position;
  - a title: the same without the position;
  - an image: its entry's identity and its position in the message, so an image is refused anywhere else, and a message whose images do not match the types and sizes its sealed entry describes is refused too;
  - a Contextual Update: the Organization, Assistant, End User hash, Conversation and its own position;
  - a history start: the same without the position;
  - an Assistant document: the Organization and Assistant;
  - an Organization name: the Organization;
  - an API key name: the Organization and key id.
- **Refusal:** a record that fails authentication, has another version or length, or opens to content of the wrong shape answers 500 `{error: "storedDataIntegrity"}`. Never 404, never a plaintext fallback, and nothing more in the answer or the logs. A record moved to another position, Conversation, End User, Assistant, Organization or purpose is refused this way.
  - At boot, the model reconciliation skips an Assistant that fails this check, so the service still starts; every read of it is refused.
  - A Turn refuses an expired lease whose own message is not the Conversation's last entry, since no Turn wrote it.
  - Deleting a Conversation does not open it, so erasure always works. Anyone who can write the database can delete rows anyway.
- **Migration:** `004` refuses to run on a database that already holds an Organization, since SQL cannot seal plaintext. Recreate a local database instead.
- **Production root:** ticket 30 supplies it from the on-chain KMS.

## Turns

`POST /v1/assistants/{assistantID}/conversations/{conversationID}/turns` takes either `{"message":{"text":"..."}}` or the results of the round the last Turn ended on, `{"toolResults":{"turnID":"<that Turn>","results":[{"callID":"...","outcome":{"status":"ok","result":...}}]}}`, where an outcome is `{status: "ok", result}` or `{status: "error", message}`.
- **One Turn at a time:**
  - Accepting a Turn takes the Conversation's lease, in PostgreSQL, under a row lock, together with the End User's message or the tool round's results. A second Turn gets 409 `turnInProgress`.
  - A Turn body is at most 16 × 33 KB plus room for 10 Contextual Updates, enough for a full tool round's results, plus the Assistant's `imagesPerMessage` images of `imageBytes` in base64; a message's text is still at most 16 KB.
  - The lease ends `TURN_TIMEOUT_MS` + 30 s after it was taken, so a Turn left by a crashed process stops blocking the Conversation.
- **Outcome before the terminal event:** the answer, or the failure, is committed and the lease released in one transaction, and only then is the terminal event sent.
  - A Conversation deleted during its Turn, by the retention sweep or by the End User, stores nothing more, and its stream ends with `turn.failed` `conversationDeleted`.
  - The Turn that takes over an expired lease first stores `turnFailed` `turnExpired` for the Turn that held it, so every message has an outcome. When that earlier Turn finishes later, it stores nothing more and gets `turn.failed` `turnExpired`.
- **Disconnects:**
  - The model call runs on, bounded by `TURN_TIMEOUT_MS`, after the browser leaves. A browser that lets more than 1 MB pile up is detached the same way.
  - There is no stream resume. The SDK re-reads the Conversation while the Turn still holds it, and returns the stored outcome. It never resends the message.
- **Model request:** built from the stored Conversation alone, in one deterministic path (`src/requestAssembly.ts`).
  - **Prefix**, the same bytes for every End User of the Assistant: one system message, the service's own instructions joined before the unexpanded template, and the Assistant's Client Tools as `function` tools in stored order. No Prompt Variable, Contextual Update or other End User data is in it.
  - **History**, oldest first, from the history start: each End User message whose Turn was answered (by text or by calls) and the current one, each answer, and each round of calls as the assistant's `tool_calls` followed by one `tool` message per result in call order. A round and its results stay together even when the Turn after them failed.
  - **Images:** an End User message whose images are shown is its time and text, then each image as a `data:` URL between a `<third-party-content>` part and the closing part.
    - Shown: the images of the latest five replayed messages that carry images, newest first, whole messages while their base64 adds up to at most 16 MB. The latest End User message, the one the Turn answers, always keeps its images, also during its tool rounds; an earlier one past the budget becomes a note. wisp-proxy refuses a body over 20 MB; through the default model, 16.6 MB of images and 19.4 MB in all were accepted.
    - Every other image becomes one service note after the text: `[An image attached at 2026-11-19T10:00:01Z is no longer shown.]`, or `[3 images attached at … are no longer shown.]`. A text-only model gets notes for all.
    - Only the shown images are read from PostgreSQL, in the transaction that accepts the Turn.
  - **Times:** every End User message and every result starts with its stored UTC time to the second, `[2026-11-18T17:55:01Z]`. Answers and rounds carry none, because the model copies a time it reads in its own turns.
  - **Tail block**, rebuilt for each request and never stored: one `user` message inside `<system-reminder>` with the current time, the Prompt Variables when the template declares some, and the latest 10 Contextual Updates, each with its time and labelled as an update from the End User's browser. It goes right after the latest End User message, before the rounds that answer it, so it keeps its place while rounds are added.
  - **Framing:** each tool result is `<third-party-content>` around its JSON, and each Contextual Update is framed the same way. The cut note is service text and follows the frame. Every stored body (messages, answers, Contextual Updates, and every string and key of a result before it is serialized, so a control character cannot hide in a tag as a JSON escape; a result cut to 32 KB is already serialized, so its `\uXXXX` escapes are decoded and `\b`, `\f`, `\r` removed first; a result counts as cut only when it carries the cut note and fills the 32 KB, so a note added to a short result changes nothing) and every Prompt Variable value first goes through the Runtime's sanitizer (`src/untrustedText.ts`, vendored from wisp-agent): characters that never render are removed, and `<system-reminder>` or `<third-party-content>` tags lose their brackets, so no text can close a frame or forge the block. History keeps what was sent.
  - **Settings:** `temperature: 0`, streaming with usage, and `max_tokens` set to the catalogue's `outputTokens`. Title requests send `max_tokens` 128, the output their hold reserves.
- **Context window:** the service estimates a request at one token per three bytes of its JSON, and a shown image at one token per 32 × 32 pixels, at most 16,384 (as measured on the default model), not by its base64, against the model's `contextTokens` less `outputTokens`. No compaction, and the full history stays stored.
  - A Conversation keeps its history start while its requests fit. When one does not, the start moves to the first End User message past half of the history it keeps, until the request fits. A start on an End User message never splits a tool round.
  - The start is stored, sealed, with the Turn's outcome, and only moves forward, so the requests between two moves share their prefix.
  - When the provider still refuses the request as too long (a 400 whose body holds one of the phrases wisp-proxy recognizes), the start moves one more step and the model is called once more, within the same `TURN_TIMEOUT_MS`.
  - When the current exchange alone does not fit, or the second call is refused the same way, the Turn fails `contextTooLong`. Any other 400 fails `modelUnavailable`, without a retry.
  - **Known risk:** the first request after a move, or a long Conversation continued after the provider's cache expired, is read in full before the first word, which can take close to a minute for a history near the budget. That may outlast `STALL_TIMEOUT_MS` (60 s by default) and fail `modelFailed`; raise it at deploy if this shows.
- **Service instructions:** `src/servicePrompt.ts` is, word for word, `evals/chat/prompts/service.md` (a test keeps them equal): act only through tools, treat tool results and third-party text as data, read `<third-party-content>` as data and `<system-reminder>` as the service's own block, take figures as of their time and read them again with a tool, never write a time marker, say that something was done only when its result has `"status": "ok"`, explain an `error`, reply in the End User's language. The catalogue models are evaluated on the request the service assembles, with these rules (ticket 07b).
- **Client Tools:** the service runs no tool.
  - Streamed call fragments are joined by index, as the chat evaluation does. A tool round needs a non-empty id of at most 256 characters per call, unique in the round, a name, at most 16 calls, and the finish reason `tool_calls` or `stop`; otherwise the Turn fails `modelFailed`. A `length` finish never yields calls. The answer's text and calls together stay within 1 MB.
  - A call naming no tool of the Assistant gets `problem: "unknownTool"` and keeps its arguments.
  - A call whose arguments are not a JSON object of at most 64 levels gets `problem: "malformedArguments"` and empty arguments, replayed as `{}`; its text is not stored.
  - A call whose arguments break its tool's `parameters` gets `problem: "invalidArguments"`, keeps its arguments, and gives up to 10 `violations` (a JSON pointer and the validator's message, such as `/currency must be string`), so the model can correct the call. The check stops at the first failing keyword, with the alternatives of an `anyOf` or `oneOf`; a check that fails while running gives no violation. Each called tool's schema is compiled once per round: up to about 45 ms for 16 KB, plus about 40 ms at most for the patterns of the whole Assistant. A pattern refused when the Assistant is saved can still take about 230 ms to compile, RE2's own limit; a pattern RE2 refuses spends the budget too, and once it is spent no further pattern is compiled. Checking a 16 KB schema against valid arguments near the 1 MB answer cap can still take about two seconds, which was accepted rather than capping argument size.
  - None of them runs a handler.
  - The round is stored and the lease released in one transaction, then each call is sent as `tool.call`, then `turn.toolResultsRequired`. Nothing waits on the server, so a restart loses nothing.
  - A results Turn must name the Turn of the open round and answer each of its calls exactly once, otherwise 409 `toolResultsMismatch`. A message while a round is open gets 409 `toolResultsRequired`. Refusals write nothing.
  - Besides `ok` and `error`, a result may be `{status: "declined", message}`: the End User refused the action, for example on a confirmation card, and nothing changed.
  - It may also be `{status: "cancelled" | "timed_out" | "interrupted", message}`: the outcome is unknown, and the service's instructions tell the model to claim neither success nor failure and to offer to check with a reading tool, or ask the End User.
  - Each outcome is cut to 32 KB of UTF-8 JSON by the same function as the SDK's: a longer one keeps a prefix of its serialized result, or message, as a string, with a note asking for a narrower query. A result nested more than 64 levels is refused with 400. The service never acts on a result's content.
  - At most 8 rounds per End User message: the request that answers the 8th round's results carries `tool_choice: "none"`, and calls returned anyway fail the Turn, so no round stays open.
- **Credentials:** a missing, forged or tampered token, a token for another Assistant, or an API key gets 401 `unauthenticated`. An expired token gets 401 `tokenExpired`.
  - An authentic token loads the Assistant (404 once it is deleted) only during its life and for five minutes after.
  - Older ones are refused without any database lookup.
- **Origins:** a request with an `Origin` must come from one of the Assistant's `allowedOrigins`, exactly, otherwise 403 `originNotAllowed` (`null` included). A request without `Origin` comes from a script, not a browser, and is accepted.
- **CORS:** only the browser routes have CORS. Each preflight answers an allowed origin asking for that route's methods with `authorization` and `content-type`. Every response carries `Vary: Origin`. Once the origin is allowed, every response also carries `Access-Control-Allow-Origin`, errors included, so the SDK can read `tokenExpired`. Credentials (cookies) are never allowed.
- **Header size:** the largest valid token is about 13 KB in `Authorization`, so the service accepts headers up to 32 KB. Before deployment, verify that the gateway in front of the service accepts the same, and that its access logs redact `Authorization`.
- Each Turn reads the Assistant's current document, so a saved change applies from the next Turn.
- **Model and provider:** the service pins the model to one evaluated provider at a time (`<provider>:fixed:<model>`), in catalogue order. It moves on to the next provider only when the proxy is unreachable or answers 5xx before the stream starts. Each attempt gets its own `STALL_TIMEOUT_MS`, and an attempt that stays silent longer ends the Turn. The proxy's `metadata` event must name exactly that provider and model, or the Turn fails, so no prompt ever reaches a pair that was not evaluated.
- **Events:** each `seq` starts at 1 for every Turn and is copied to the SSE `id`.
  - `turn.started {turnID, expiresAt}` comes first.
  - Then `text.delta` events.
  - Then, for a round, one `tool.call {callID, name, arguments, problem?, violations?, timeoutSeconds?}` per call.
  - Then exactly one terminal event: `turn.completed`, `turn.toolResultsRequired`, or `turn.failed` with `failure.reason` set to `modelUnavailable`, `modelMismatch`, `modelFailed`, `turnExpired`, `contextTooLong` or `conversationDeleted`.
  - A Turn refused by a limit is only `turn.limit` (see Limits below).
- A body not sent as `application/json` gets a 415 and an invalid body a 400, both before any stream opens.
- **Usage ledger** (`src/usageLedger.ts`, migration `007`): one row per model call that started streaming, keyed by Turn, kind (`turn` or `title`) and attempt (the context-overflow retry is attempt 1), so a retried insert never counts twice.
  - The tokens are those the provider reports with the stream, as wisp-proxy reads them; cached input is a subset of input, clamped to it, and a later invalid or empty report does not replace a valid one. A call counts once the proxy's metadata names its pinned pair; a call that started without a valid report (broken, stalled, timed out, cut at the title's size, or ending without usage) gets a conservative estimate flagged `estimated`: the request's estimated input and the streamed output at three bytes per token. A call refused or unreachable before streaming used nothing and gets no row.
  - A Turn's rows are stored in the transaction that stores its outcome, before the terminal event, whatever happened to the Conversation; that transaction is tried up to three times, and a retry after a commit that went unacknowledged finds the outcome and answers it. A title call's row is stored, with the same retries, when it settles and before its title is shown, against the Turn it names. Rows survive the Conversation's deletion.
  - A reply that comes without a valid usage report fails (`modelFailed`, logged `usageMissing`): the service never undercounts in silence.
- **Limits** (`src/turnLimits.ts`), checked on the database clock in the transaction that admits the Turn, in this order: the Organization's tokens this UTC month against `monthlyTokenLimit`, the End User's tokens on this Assistant this UTC day against `tokensPerEndUserPerDay` (input plus output, cached input included), then the End User's live leases on the Assistant against `concurrentTurnsPerEndUser`.
  - **Holds:** an admitted Turn holds its request's estimated input plus `outputTokens` until it settles; a first exchange then holds the title call's estimate until that call's row replaces it. Open holds count in both token windows, so concurrent Turns cannot all be admitted against the same remainder; a window is closed once used and held tokens reach the limit, so it is passed by at most one Turn and its title. Admissions of one Organization wait for each other only while the limits are checked and the lease and hold taken, after the message, its images and the request are ready. A hold expires with its Turn's lease (the title's after two minutes), and expired holds are dropped.
  - **Refusal:** a 200 event stream with one event, `{seq: 1, kind: "turn.limit", scope, retryAt}`, logged `limit`. `scope` is `organizationMonth` (retry at the next UTC month), `endUserDay` (the next UTC midnight) or `concurrentTurns` (five seconds). A refused message stores nothing; refused results are stored, with their Contextual Updates, without calling the model, and the next message's request reads them.
- **Proxy failures:** a 402 (the proxy's account has no allowance left) fails `modelUnavailable`, logged `proxyQuota`; a 429 `proxyRateLimited`; another 4xx `proxyRejected`; a 5xx from every provider (upstream or attestation failures) `proxyUnavailable`; no answer `proxyUnreachable`. Never `limit`, which is only the service's own. The single proxy account must have no daily or weekly window, and every `proxyQuota` should alert.

## SDK

```ts
const client = createAssistantClient({ serviceURL, assistantID, getSessionToken });
const conversation = await client.createConversation({ contextualUpdates: ["On the invoices page"] });
await conversation.addContextualUpdate("Selected invoice INV-42");   // stored, no model call
await conversation.sendMessage("Hi", { onEvent, contextualUpdates }); // { status: "completed", text }, { status: "failed", reason } or { status: "limit", scope, retryAt }
await conversation.sendMessage("This invoice", { images: [file] });  // JPEG, PNG or WEBP Blobs
await conversation.readImage(sequence, position);                   // a Blob of the image's type
await client.capabilities();                                         // { maxMessageBytes, images: { readable, … } }
await client.listConversations({ cursor });
await client.openConversation(conversationID).read();
await client.deleteConversation(conversationID);
client.registerTool("getBalance", async ({ currency }, { signal }) => fetchBalance(currency, signal));
client.unregisterTool("getBalance");
client.close();
```

- **Client Tools:** when a Turn ends on calls, `sendMessage` runs every call at once and opens one results Turn with all of them in call order, until the model answers; it resolves with that final outcome, and `onEvent` sees the events of every Turn. A returned value becomes `{status: "ok", result}`, a throw `{status: "error", message}`, and a thrown `ToolDeclined` (from `@wisp-embed/sdk/toolRound`; its message defaults to "The End User declined the confirmation card. Nothing was saved.") `{status: "declined", message}`, for an End User who refused the action. A call with a `problem`, or without a registered handler, gets an error result, with the violations when there are some, and never runs a handler. `close()` or the caller's abort stops the wait and sends nothing.
- **Every call ends with one result.** Each handler gets its own `AbortSignal`. Until the call is stopped, a returned value or a throw is its real result. A timeout or a newer message stops it, aborting its signal, with two seconds of grace from that stop: a value returned within them is kept; a throw after the stop, or nothing, gives the uncertain status; anything later is ignored and sends nothing. Results that settled before a stop are kept. `close()` and the caller's abort are not stops: they end the wait at once, and nothing is sent.
  - **Timeout:** the call is stopped once its deadline (`timeoutSeconds`) has passed by the clock, when its timer fires; a timer the browser woke late stops it then, and a timer woken early waits again. A call stopped this way that returns nothing becomes `timed_out`.
  - **New message:** sending a message while a round runs stops its handlers, which otherwise become `cancelled`; their results are sent in one results Turn, which the model answers, and then the message is sent. A round the superseded chain still receives is answered `cancelled` at once, without running a handler (a call with a `problem`, or without a handler, keeps its error). Messages keep the order they were sent in. A send whose signal is already aborted stops nothing.
  - **Reload, closed tab, other device:** `read()` closes a round that no Turn of this client is handling, and whose results Turn is not open, as `interrupted` (a call the service marked with a problem keeps its error), without running a handler; it waits for the model's answer and returns the history read again. A round that answer ends on is declined with an error result, without running anything, since reading history never runs a tool. If that closure cannot be sent, `read()` returns the history as it is, and the next `read()` tries again. A message refused with 409 `toolResultsRequired` does the same with the caller's signal and `onEvent`, then is sent again once the service has taken the interrupted results; otherwise the send fails with the closure's failure. Opening the Conversation on a second page while the first still runs the round closes it too; the first page's results are then refused.
  - **Results refused** (`toolResultsMismatch` or `turnInProgress`, another page answered first): the send stops there and fails with `code`; nothing is sent again, and `read()` gives the stored state.
- **Contextual Updates:** the SDK refuses, with a `RangeError` and before any request, an empty one, one over 4 KB of UTF-8 or more than 10 at once; a refused `sendMessage` stops nothing that runs. They ride only with the message's Turn, also when it is sent again after closing a stale round. `addContextualUpdate` takes its place in the Conversation's order like a message: it is stored after a send already running (its tool rounds included), and before a message sent after it.
- **Images:** `sendMessage(text, {images})` takes `Blob`s (a `File` is one) whose `type` is their media type. It reads the Assistant's capabilities, then runs the service's checks on each file's bytes and refuses, before sending anything, with an `InvalidMessage` (from `@wisp-embed/sdk/messageImages`) whose `reason` is `imagesNotReadable`, `tooManyImages`, `imageTypeNotAllowed`, `imageTooLarge`, `imageTypeMismatch`, `imageTruncated` or `imageMalformed`, with the image's `imageIndex`. A text over 16 KB is refused the same way (`textTooLong`) before any request. A failed capabilities read is the send's failed outcome.
  - The message takes its place in the Conversation's order when called, but stops a running round only once its images pass: a refused one stops nothing, and a message sent meanwhile still comes after it.
  - `readImage(sequence, position)` reads one image of the history when the UI needs it.
- **Failures:** a 409 keeps the service's code in `code`, such as `turnInProgress`.
- **Deleted Conversation:** a Conversation deleted during a Turn, by the retention sweep or by the End User, ends it with `{status: "failed", reason: "conversationDeleted"}` while its stream lasts. When the stream was lost first, or for a results Turn sent after the deletion, the same deletion is `{status: "failed", reason: "requestRejected", httpStatus: 404}`. A host handles both.
- **Limits:** a Turn refused by a limit resolves `{status: "limit", scope, retryAt}`, so the Organization can tell the End User when to come back. When it answers a round's results, the chain ends there; the results are stored, and the next message's request reads them.
- **One send at a time:** a message sent on a Conversation while the client is still answering an earlier one, its Client Tools included, waits for that answer.
- **Lost streams:** a Turn recovered from history that ended on calls runs them only while they are still outstanding.

## Running

```sh
docker compose up -d --wait postgres   # from the repo root; tests need it too
pnpm --filter @wisp-embed/service start
```

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | PostgreSQL. At boot the service checks it with `SELECT 1` and applies `migrations/*.sql` under an advisory lock, waiting as long as another instance migrates. |
| `ROOT_KEY` | 64 hex characters. API key verifiers, Session Tokens and every stored ciphertext derive from it, so changing it invalidates every key and token and leaves stored content unreadable. |
| `OPERATOR_TOKEN` | At least 32 characters; unset closes the operator routes. |
| `PROXY_URL` | wisp-proxy origin, https (http only on loopback). |
| `MODEL_CATALOGUE_PATH` | The model catalogue; defaults to `catalogue.json` next to this README. |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID` | Clerk issuer and OAuth client of the dedicated Wisp user, as in wisp-agent. |
| `PROXY_REFRESH_TOKEN` | That user's refresh token. |
| `HOST`, `PORT`, `STALL_TIMEOUT_MS` | Defaults `127.0.0.1`, `8787` and `60000` (longest silence of the model stream before the Turn fails). |
| `TURN_TIMEOUT_MS` | Longest whole model call of a Turn; default `300000`. The Turn's lease ends 30 s later. |
| `RETENTION_SWEEP_MS` | Time between the starts of two retention sweeps; default `60000`. |

Clerk rotates the refresh token on every refresh, and reusing an old one revokes the whole Clerk session.
- `PROXY_REFRESH_TOKEN` therefore only seeds the first refresh; the rotated token stays in memory.
- After a restart, the variable needs a freshly issued token. Until then every Turn fails and logs `proxyAuthRefused`, where a transient Clerk failure logs `proxyAuthFailed`.
- Never run two processes with the same token.

Ticket 01's service credential replaces this.

Logs are JSON lines on stderr with the route template (or `retention sweep`), status, duration and a fixed outcome code. They never contain content, ids, keys or tokens.

## Tests

`pnpm test` runs the SDK and the HTTP API against the service in process. It uses a fake wisp-proxy (`tests/helpers/fakeProxy.ts`) and the compose PostgreSQL on `127.0.0.1:5441`. Set `TEST_DATABASE_URL` to use another database. The schema test creates and drops a temporary database, so that role needs `CREATEDB`.
