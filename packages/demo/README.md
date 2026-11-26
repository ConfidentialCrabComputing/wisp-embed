# Wisp Embed local demo

A one-laptop sales demo. Tallyfox, a fictional invoicing app, embeds a Wisp assistant through `@wisp-embed/react`. Nothing is deployed.

```sh
pnpm demo --env-file /path/to/demo.env                 # scripted mode (default): no real model, no cost
pnpm demo --real-model --env-file /path/to/demo.env    # real mode: the real wisp-proxy and model
```

Run from the repo root. `DEMO_ENV_FILE=/path/to/demo.env` can replace `--env-file`.

## Modes

**Scripted (default).** A fake wisp-proxy streams deterministic answers chosen by keyword (`scripts/demoResponder.ts`, `scripts/demoReplies.ts`), drives the Client Tool rounds and quotes the Knowledge Base passages the service retrieved. Proxy attestation is off (loopback), the model is `scripted-demo` from `catalogue.json`, dictation is off.

**Real model (`--real-model`).** The service talks to the real wisp-proxy at `PROXY_URL`:

- the production catalogue (`packages/service/catalogue.json`) and its default model;
- the proxy attestation on: the Runtime's signed pins (`https://pins.usewisp.io/signed-pins.json`) and Phala's PCCS. The first cycle runs before the service listens; any outcome other than `proxyAttested` stops the demo with its failure class (for example `attestationUnreachable`), instead of a demo where every Turn fails `modelUnavailable`;
- dictation on (Whisper through the proxy), with a microphone button in the composer;
- the proxy credential of a Wisp user. At each start the demo opens a browser tab for an OAuth sign-in (PKCE, loopback callback on `127.0.0.1:49873`, or 49874 to 49877 when it is busy). It prints only the signed-in Clerk user ID. The refresh token stays in memory and is never printed or written.

**Each start needs a fresh sign-in.** Clerk rotates the refresh token on every refresh and revokes the whole session when a used token comes back, so a token serves exactly one service start.

**Billing.** In real mode every model call and dictation is billed to the signed-in Wisp account.

In both modes the service itself runs on the laptop with a fake TDX quote, so the widget uses `verification="off"` (accepted only on localhost) and says "Local demo · verification off". Only a production deployment (ticket 30, #44) can show a verified attestation of the service.

## What one start does

1. Starts PostgreSQL (`docker compose up -d --wait postgres`) and fetches the embedding model the Knowledge Base needs (`pnpm --filter @wisp-embed/service fetch-model`, skipped when the model on disk matches its sha256). Then it recreates the database `wisp_embed_demo`. Nothing survives a restart: `ROOT_KEY` and `OPERATOR_TOKEN` are generated at each start.
2. Starts the service in process on http://127.0.0.1:8787, in the chosen mode.
3. Provisions Tallyfox the real way (`scripts/provision.ts`): an enrollment key pair, `POST /v1/operator/organizations` linked to `CLERK_LINKED_ORG`, `enroll()` for the first API key, then the Assistant (prompt in `scripts/assistantPrompt.ts`, allowed origin `http://localhost:5174`, Client Tools `findInvoices` and `sendPaymentReminder` in `src/clientTools.ts`) and the three Knowledge Base files of `knowledge/`, and waits until they are indexed.
4. Serves the demo site on http://localhost:5174. A Vite middleware (`scripts/sessionTokenPlugin.ts`) holds the API key and mints Session Tokens for one End User; the browser gets only the token.
5. Runs the Console (`pnpm --filter @wisp-embed/console dev`) on http://localhost:5173.

Ctrl-C stops everything.

## Env file

Names only; never commit the values.

| Name                                                                             | Mode                                             | Used for                                                                                              |
| -------------------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `MEMBER_JWT_ISSUER`, `MEMBER_JWKS_URL`, `MEMBER_JWT_AUDIENCE`, `CONSOLE_ORIGINS` | both                                             | the service's Member sign-in (Console)                                                                |
| `VITE_CLERK_PUBLISHABLE_KEY`                                                     | both                                             | the Console's Clerk application                                                                       |
| `CLERK_LINKED_ORG`                                                               | both                                             | the Clerk Organization the demo Organization is linked to, so its Members see it in the Console       |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`                                                  | real                                             | the Wisp Clerk issuer and OAuth client of the proxy sign-in                                           |
| `PROXY_URL`                                                                      | real                                             | the wisp-proxy origin                                                                                 |
| `PROXY_REFRESH_TOKEN`                                                            | real, only with `--proxy-refresh-token-from-env` | a stored refresh token, used instead of the browser sign-in for an unattended run. Using it spends it |

Other names in the file (such as `CLERK_SECRET_KEY`) are ignored and never passed to a child process.

## What to show

- Streamed answers: "Hi! What can you do?"
- Knowledge Base answers: "How do I invoice an EU business without VAT?", "Can my clients pay by card?", "How do late payment fees work?"
- A Client Tool that reads data from the page: "What's overdue right now?"
- A Client Tool with a confirmation card: "Remind the client with the oldest overdue invoice" (two tool rounds), or "Send a reminder for INV-2047". Decline sends `ToolDeclined`.
- Contextual Updates: click an invoice in the table, then ask "What about the invoice I'm viewing?" or "Remind this client". The page sends the opened invoice with `sendContextualUpdate`, again for each new Conversation.
- Images: the "+" button in the composer attaches up to the Assistant's image limit (`sendUserMessage(text, { images })`); a reopened Conversation reads them back with `readImage`. The scripted model only acknowledges them; the real model reads them.
- History: list, reopen and delete Conversations; status in the header.
- The Privacy tab explains what a production deployment verifies.

## Limits

- Scripted answers are in English and keyword-based; a question that no keyword and no Knowledge Base passage matches gets an honest "not in the help center" answer.
- The invoices live in the page's memory; a reload resets them.
- The scripted model cannot see images.

## The robot and its functions

A second demo page, without a chat: a robot in a room of cells, and a brain that is an Embed Assistant. The page gives the brain six functions as Client Tools (`look`, `moveTo`, `pickUp`, `drop`, `use`, `push`). The visitor types or dictates a goal, and the brain reaches it by calling them. The page shows what Embed is for a developer: a brain that calls the page's own functions, with no AI code in the page and no access to the page's systems.

```sh
pnpm --filter @wisp-embed/demo robot /path/to/secrets.json   # {"serviceURL", "apiKey"} of an Organization
pnpm --filter @wisp-embed/demo test                          # the room's rules, without a model
```

Unlike the Tallyfox demo, this page runs against a deployed service with attestation verification on. `scripts/robotDev.ts` plays the page's backend: it creates or updates the Assistant "Robot brain (demo)" in the Organization (prompt and tools in `src/robot/robotTools.ts`, allowed origin `http://localhost:5174`), mints Session Tokens, and serves http://localhost:5174/robot.html. It never prints the key. `ROBOT_MODEL=<model id>` picks a model other than the catalogue default; small models plan poorly. Every goal is billed to the Organization.

- **The room** (`src/robot/world.ts`): six levels with keys, doors, crates, a plate and a gate; several have two solutions. Clicking a cell builds or removes a wall.
- **The page's whole integration** (`src/robot/robotHandlers.ts`): the six handlers. The page shows this file as its own source.
- **Switches**: the page refuses to run a switched-off function, and names the switched-off ones in the message it sends. The Assistant still lists all six tools, so the brain can still ask; the page has the last word.
- **One message per goal**: the goal, the functions the page runs, and the room as JSON, in a new Conversation each time.
- **Rounds**: the service allows 8 rounds of calls per message. When they run out before the level is complete, the page sends the goal again, up to 3 times.
- **Dictation**: the microphone button uses the SDK's dictation; the transcribed goal is sent at once.
