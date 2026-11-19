# Wisp Embed service

The walking skeleton (ticket 09): `POST /v1/assistants/{assistantID}/turns` takes `{"message":{"text":"..."}}` for the preconfigured Assistant `skeleton`, calls wisp-proxy and answers with server-sent events.

- Each event's `seq` starts at 1 for every Turn and is copied to the SSE `id`.
- `text.delta` events come first, then exactly one terminal event:
  - `turn.completed`;
  - `turn.failed`, with `failure.reason` set to `modelUnavailable`, `modelMismatch` or `modelFailed`.
- An unknown Assistant gets a 404, a body not sent as `application/json` a 415 and an invalid body a 400, all before any stream opens.

There is no authentication on the route yet (ticket 12), so it must not be deployed.

## Running

```sh
docker compose up -d --wait postgres   # from the repo root; tests need it too
pnpm --filter @wisp-embed/service start
```

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | PostgreSQL; the service refuses to start when `SELECT 1` fails. No tables yet. |
| `PROXY_URL` | wisp-proxy origin, https (http only on loopback). |
| `MODEL` | Model id sent to the proxy. The proxy's `metadata` event must name exactly this model, or the Turn fails. |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID` | Clerk issuer and OAuth client of the dedicated Wisp user, as in wisp-agent. |
| `PROXY_REFRESH_TOKEN` | That user's refresh token. |
| `HOST`, `PORT`, `STALL_TIMEOUT_MS` | Defaults `127.0.0.1`, `8787` and `60000` (longest silence of the model stream before the Turn fails). |

Clerk rotates the refresh token on every refresh, and reusing an old one revokes the whole Clerk session.
- `PROXY_REFRESH_TOKEN` therefore only seeds the first refresh; the rotated token stays in memory.
- After a restart, the variable needs a freshly issued token. Until then every Turn fails and logs `proxyAuthRefused`, where a transient Clerk failure logs `proxyAuthFailed`.
- Never run two processes with the same token.

Ticket 01's service credential replaces this.

Logs are JSON lines on stderr with the route template, status, duration and a fixed outcome code, never content, ids or tokens.

## Tests

`pnpm test` runs the SDK against the service in process, with a fake wisp-proxy (`tests/helpers/fakeProxy.ts`) and the compose PostgreSQL on `127.0.0.1:5441`. Set `TEST_DATABASE_URL` to use another database.
