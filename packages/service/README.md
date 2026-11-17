# Wisp Embed service

Organizations, their API keys and their Assistants (ticket 10), the model catalogue (ticket 11), and one streamed Turn per request (ticket 09).

## Operator

Sign-up is closed. Only Wisp's Operator creates an Organization, with the `x-wisp-operator-token` header set to `OPERATOR_TOKEN`. When `OPERATOR_TOKEN` is unset, these routes answer 401.

| Route | Body | Answer |
|---|---|---|
| `POST /v1/operator/organizations` | `{name, monthlyTokenLimit}` | 201: the Organization and its `bootstrapKey`, whose `key` is shown only here |
| `PUT /v1/operator/organizations/{organizationID}/monthly-token-limit` | `{monthlyTokenLimit}` | 200: the Organization |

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
| `DELETE /v1/api-keys/{keyID}` | 204: the key is refused from its next request on. 409 for the Organization's last key that reaches every Assistant. |
| `GET /v1/models` | `{models: [{modelID, label, default, images, price, regions}]}`, for any key |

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
  "dictation": false
}
```

- **`prompt`:**
  - Each `{{variable}}` of the template is declared, and each declared variable appears in it.
  - A `{{` that is not exactly one slot, such as `{{ plan }}` or `{{{plan}}}`, is refused.
  - The template is at most 32 KB in UTF-8.
- **`model`:** an id from the model catalogue. A new Assistant without one gets the current default, stored explicitly. A replace must name it.
- **`limits`:**
  - `imageBytes` defaults to 2 MB and `imagesPerMessage` to 5.
  - The token and concurrency limits are required.
  - Nothing enforces them yet.
- **`retentionMinutes`:** at least 15.
- **`allowedOrigins`:** each origin is written exactly as a browser sends it: `https://host[:port]`, or `http://` on localhost.

### Keys

A key is `wek_<keyID>_<secret>`, where the secret is 256 random bits. The database stores only an HMAC-SHA-256 verifier. A key's last use is recorded only when the request passes the access check. The HMAC key is derived from `ROOT_KEY` with HKDF and covers:
- the key id,
- the Organization,
- the Assistant list,
- the secret.

So a database row cannot be forged, moved to another Organization or widened without `ROOT_KEY`.

### Model catalogue

`catalogue.json` lists the models the chat evaluation passed (ticket 07, `evals/chat/results/catalogue-2026-11-16/verdict.json`), with the default it chose. Each model lists its evaluated providers, with their rates and their region (`null` while the provider publishes none, with the source that says so). A test keeps the file equal to the verdict. `MODEL_CATALOGUE_PATH` points to another file, and the service refuses to start when the file is invalid: no model, a duplicated id, zero or several defaults.

- **`GET /v1/models`:**
  - `price` is one rate per model, in USD per million tokens: the highest among its providers, for input, cached input and output. A provider that publishes no cached rate counts at its input rate, as in the evaluation.
  - `regions` lists each provider's region.
  - `images` says whether every provider of the model reads images.
- **Withdrawn models:**
  - At boot, an Assistant whose model is no longer listed moves to the default. Its responses then carry `modelWithdrawal: {previousModelID, movedAt}`.
  - When the model it was moved to is withdrawn in turn, the notice keeps the model the Organization chose.
  - A replace clears the notice. A Turn on such an Assistant reconciles it first, so a model written by an older instance is never served.

## Turns

`POST /v1/assistants/{assistantID}/turns` takes `{"message":{"text":"..."}}` and answers with server-sent events.
- Each Turn reads the Assistant's current document, so a saved change applies from the next Turn.
- The template is sent unexpanded as the system message.
- **Model and provider:** the service pins the model to one evaluated provider at a time (`<provider>:fixed:<model>`), in catalogue order. It moves on to the next provider only when the proxy is unreachable or answers 5xx before the stream starts. Each attempt gets its own `STALL_TIMEOUT_MS`, and an attempt that stays silent longer ends the Turn. The proxy's `metadata` event must name exactly that provider and model, or the Turn fails, so no prompt ever reaches a pair that was not evaluated.
- Each event's `seq` starts at 1 for every Turn and is copied to the SSE `id`.
- `text.delta` events come first, then exactly one terminal event:
  - `turn.completed`;
  - `turn.failed`, with `failure.reason` set to `modelUnavailable`, `modelMismatch` or `modelFailed`.
- An unknown Assistant gets a 404, a body not sent as `application/json` a 415 and an invalid body a 400, all before any stream opens.

The route has no authentication until Session Tokens (ticket 12). It exists only when `ALLOW_UNAUTHENTICATED_TURNS=true`, which is for local development and tests.

## Running

```sh
docker compose up -d --wait postgres   # from the repo root; tests need it too
pnpm --filter @wisp-embed/service start
```

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | PostgreSQL. At boot the service checks it with `SELECT 1` and applies `migrations/*.sql` under an advisory lock, waiting as long as another instance migrates. |
| `ROOT_KEY` | 64 hex characters. The API key verifiers derive from it, so changing it invalidates every key. |
| `OPERATOR_TOKEN` | At least 32 characters; unset closes the operator routes. |
| `ALLOW_UNAUTHENTICATED_TURNS` | `true` opens the unauthenticated Turn route; default `false`. |
| `PROXY_URL` | wisp-proxy origin, https (http only on loopback). |
| `MODEL_CATALOGUE_PATH` | The model catalogue; defaults to `catalogue.json` next to this README. |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID` | Clerk issuer and OAuth client of the dedicated Wisp user, as in wisp-agent. |
| `PROXY_REFRESH_TOKEN` | That user's refresh token. |
| `HOST`, `PORT`, `STALL_TIMEOUT_MS` | Defaults `127.0.0.1`, `8787` and `60000` (longest silence of the model stream before the Turn fails). |

Clerk rotates the refresh token on every refresh, and reusing an old one revokes the whole Clerk session.
- `PROXY_REFRESH_TOKEN` therefore only seeds the first refresh; the rotated token stays in memory.
- After a restart, the variable needs a freshly issued token. Until then every Turn fails and logs `proxyAuthRefused`, where a transient Clerk failure logs `proxyAuthFailed`.
- Never run two processes with the same token.

Ticket 01's service credential replaces this.

Logs are JSON lines on stderr with the route template, status, duration and a fixed outcome code. They never contain content, ids, keys or tokens.

## Tests

`pnpm test` runs the SDK and the HTTP API against the service in process. It uses a fake wisp-proxy (`tests/helpers/fakeProxy.ts`) and the compose PostgreSQL on `127.0.0.1:5441`. Set `TEST_DATABASE_URL` to use another database. The schema test creates and drops a temporary database, so that role needs `CREATEDB`.
