# Wisp Embed demos

A site of cases: each is a made-up product with an Embed Assistant inside. The main page lists them; each case has its own page.

| Case       | Page             | Shows                                                                                    |
| ---------- | ---------------- | ---------------------------------------------------------------------------------------- |
| `robot`    | `/robot.html`    | no chat: a brain that reaches a goal by calling the page's functions                     |
| `exchange` | `/exchange.html` | a trading terminal whose chat drives the screen: charts, levels, what-if paths, alerts, orders behind a confirmation card |
| `clinic`   | `/clinic.html`   | a patient portal: the open lab result as page context, notes marked on the page, photos, dictation, a visit behind a confirmation card |
| `hr`       | `/hr.html`       | an employee portal: a Knowledge Base (the handbook in `knowledge-hr/`) and prompt variables, so two people get different answers; a leave request behind a confirmation card |
| `tallyfox` | `/tallyfox.html` | an in-app chat that reads the page's data, acts behind a confirmation card, uses a Knowledge Base |

## Against a deployed service

```sh
pnpm --filter @wisp-embed/demo provision /path/to/secrets.json [extra allowed origin ...]   # once, and after a prompt, tool or origin changes
pnpm --filter @wisp-embed/demo dev /path/to/secrets.json                               # serves http://localhost:5174
```

`secrets.json` is `{"serviceURL", "apiKey"}` of an Organization; neither script prints the key. Attestation verification is on. Every Turn is billed to the Organization.

- **`provision`** (`scripts/provisionCases.ts`) writes the Assistant of every case (`scripts/caseAssistants.ts`): it creates it, or updates the one with the same name, and uploads the Knowledge Base files that are missing. Allowed origins are `http://localhost:5174` plus the ones given. `ROBOT_MODEL`, `EXCHANGE_MODEL`, `CLINIC_MODEL`, `HR_MODEL` and `TALLYFOX_MODEL` pick a model; without them a new Assistant gets the catalogue default and an existing one keeps its model.
- **`dev`** (`scripts/dev.ts`) changes no Assistant. It finds the Assistants by name and plays the pages' backend (`scripts/demoBackend.ts`): `GET /embed/api/config` tells a page the service URL and the Assistant of each case, `POST /api/session-token?case=<key>` mints a Session Token. A case without an Assistant is hidden from the main page.
- Each browser is an End User of its own per case (in `hr`, per person the page can sign in as: `?case=hr&as=<person>`): the backend keeps a visitor id in an `HttpOnly` cookie and adds it to the End User id. Clearing the cookie gives a fresh End User with a fresh daily limit; the Organization's monthly token limit is the cap on the whole site.

## On Vercel

The site is a Vercel project whose Root Directory is `packages/demo`. `vercel.json` installs only the demo and its workspace dependencies and runs `pnpm build` (`scripts/buildSite.ts`), which writes Vercel's Build Output into `.vercel/output`: the six pages as static files, and the pages' backend (`scripts/siteFunction.ts`, the same handler as `dev`) as one bundled function at `/embed/api/config` and `/api/session-token`. The main page is drawn at build time and its HTML carries the whole page (`src/home/prerender.tsx`), so a search engine or a link preview reads it without running a script; the dev server's page is drawn in the browser.

In production the site is seen from two domains:

- **`https://usewisp.io/embed`** is the main page. The main site (`wisp-landing`, `next.config.ts`) passes `/embed` and everything under `/embed/` on to this project, so the built files and the config route are under `/embed/` here: the main page finds them from either domain. Its links to the cases name the demo's own domain.
- **`https://demo.embed.usewisp.io`** has the cases. They are not passed on, so a page a model drives never runs on the origin people sign in to Wisp on, and the Assistants allow only this origin. The main page is here too, at `/`, and names the one on `usewisp.io` as the original.

`buildSite.ts` writes both addresses into a production build (`VERCEL_ENV` is `production`); a preview deploy and a laptop are one site with relative links.

| Environment variable | Value |
| -------------------- | ----- |
| `EMBED_SERVICE_URL`  | The Embed service, `https://api.embed.usewisp.io`. |
| `EMBED_API_KEY`      | An API key of the Organization that holds the cases' Assistants. Mark it Sensitive. |
After the first deploy, run `provision` once more with the site's origin, so the Assistants allow it:

```sh
pnpm --filter @wisp-embed/demo provision /path/to/secrets.json https://demo.embed.usewisp.io
```

A function instance opens one attested channel to the service and looks the Assistants up by name when it starts, so a new Assistant shows up after the next cold start or deploy.

## The local stack

A one-laptop demo of Tallyfox with the service itself running locally. Nothing is deployed.

```sh
pnpm demo --env-file /path/to/demo.env                 # scripted mode (default): no real model, no cost
pnpm demo --real-model --env-file /path/to/demo.env    # real mode: the real wisp-proxy and model
```

Run from the repo root. `DEMO_ENV_FILE=/path/to/demo.env` can replace `--env-file`.

## Modes

**Scripted (default).** A fake wisp-proxy streams deterministic answers chosen by keyword (`scripts/demoResponder.ts`, `scripts/demoReplies.ts`), drives the Client Tool rounds and quotes the Knowledge Base passages the service retrieved. Proxy attestation is off (loopback), the model is `scripted-demo`, which the fake wisp-proxy lists from `proxyModels.json`, dictation is off.

**Real model (`--real-model`).** The service talks to the real wisp-proxy at `PROXY_URL`:

- the models wisp-proxy lists on `GET /v1/models`, and the service's default model;
- the proxy attestation on: the Runtime's signed pins (`https://pins.usewisp.io/signed-pins.json`) and Phala's PCCS. The first cycle runs before the service listens; any outcome other than `proxyAttested` stops the demo with its failure class (for example `attestationUnreachable`), instead of a demo where every Turn fails `modelUnavailable`;
- dictation on (Whisper through the proxy), with a microphone button in the composer;
- the Embed service credential, `PROXY_SERVICE_CREDENTIAL` from the env file. The demo never prints or writes it. After the first attestation cycle, the demo checks that wisp-proxy accepts it (`GET /v1/models`) and stops if not.

**Billing.** wisp-proxy does not bill calls made with the service credential yet (ticket 33). In real mode the service's own ledger and limits are the only bound on model calls and dictation.

In both modes the service itself runs on the laptop with a fake TDX quote, so the widget uses `verification="off"` (accepted only on localhost) and says "Local demo · verification off". Only a production deployment (ticket 30, #44) can show a verified attestation of the service.

## What one start does

1. Starts PostgreSQL (`docker compose up -d --wait postgres`) and fetches the embedding model the Knowledge Base needs (`pnpm --filter @wisp-embed/service fetch-model`, skipped when the model on disk matches its sha256). Then it recreates the database `wisp_embed_demo`. Nothing survives a restart: `ROOT_KEY` and `OPERATOR_TOKEN` are generated at each start.
2. Starts the service in process on http://127.0.0.1:8787, in the chosen mode.
3. Provisions Tallyfox the real way (`scripts/provision.ts`): an enrollment key pair, `POST /v1/operator/organizations`, `enroll()` for the first API key, `linkConsole()` signed by the enrollment key to link `CLERK_LINKED_ORG` and approve `DEMO_CLERK_MEMBER_USER_ID`, then the Assistant (prompt in `scripts/assistantPrompt.ts`, allowed origin `http://localhost:5174`, Client Tools `findInvoices` and `sendPaymentReminder` in `src/clientTools.ts`) and the three Knowledge Base files of `knowledge/`, and waits until they are indexed.
4. Serves the demo site on http://localhost:5174 (Tallyfox is at `/tallyfox.html`; the main page lists only Tallyfox here). A Vite middleware (`scripts/demoBackend.ts`) holds the API key and mints Session Tokens for one End User; the browser gets only the token.
5. Runs the Console (`pnpm --filter @wisp-embed/console dev`) on http://localhost:5173.

Ctrl-C stops everything.

## Env file

Names only; never commit the values.

| Name                                                                             | Mode                                             | Used for                                                                                              |
| -------------------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `MEMBER_JWT_ISSUER`, `MEMBER_JWKS_URL`, `MEMBER_JWT_AUDIENCE`, `CONSOLE_ORIGINS` | both                                             | the service's Member sign-in (Console)                                                                |
| `VITE_CLERK_PUBLISHABLE_KEY`                                                     | both                                             | the Console's Clerk application                                                                       |
| `CLERK_LINKED_ORG`                                                               | both                                             | the Clerk Organization the demo Organization is linked to, so its Members see it in the Console       |
| `OPERATOR_CLERK_ORG`                                                             | both, optional                                   | the Operators' Clerk Organization: its Members see the Operator views in the Console                  |
| `DEMO_CLERK_MEMBER_USER_ID` | both, optional | your Clerk user ID (`user_…`), approved as the first Member. Unset, the demo does not link `CLERK_LINKED_ORG`: the Console refuses every Member, and every Tallyfox Turn and dictation answers `organizationNotLinked` |
| `COPILOT_CLERK_ORG` | `pnpm copilot`, optional | the Clerk Organization Wisp's Organization is linked to (another than `CLERK_LINKED_ORG`), with `DEMO_CLERK_MEMBER_USER_ID` as its first Member. A Turn needs a verified link: unset, every Copilot Turn answers `organizationNotLinked` |
| `PROXY_URL`                                                                      | real                                             | the wisp-proxy origin                                                                                 |
| `PROXY_SERVICE_CREDENTIAL`                                                       | real                                             | the Embed service credential that wisp-proxy accepts (`EMBED_SERVICE_CREDENTIAL` there)              |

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

## Console Copilot (prototype)

```sh
pnpm copilot --env-file /path/to/demo.env                 # scripted model
pnpm copilot --real-model --env-file /path/to/demo.env    # real wisp-proxy and model
```

Run from the repo root. It does everything `pnpm demo` does, and it also embeds Wisp Embed in the Console:

1. The operator creates a second Organization, "Wisp". Its backend enrolls for an API key, links `COPILOT_CLERK_ORG` and approves `DEMO_CLERK_MEMBER_USER_ID` (a Turn needs a verified Clerk link), and creates the Assistant "Console Copilot", from the same document as production (`packages/console/src/copilotAssistant.ts`). The allowed origin of this Assistant is the Console, `http://localhost:5173`.
2. The service restarts with `COPILOT_ORGANIZATION_ID` and `COPILOT_ASSISTANT_ID`, the same database and the same root key. It then mints the Copilot's Session Tokens for signed-in Members on `POST /v1/copilot/session-tokens`, as in production (see the service README, Console Copilot). No separate token backend runs.
3. The Console starts with `VITE_COPILOT_ASSISTANT_ID`. Without it, the Console shows no Copilot.

The Member opens the Copilot with "Ask the Copilot". Nothing connects before that. "Close" hides the Copilot: its Conversation and the cards that wait for a decision stay until the page reloads or the Member changes Organization. While it is closed, the Console does not tell it which page is open. The Client Tools run in the Member's browser with the Member's own Console token, so the Copilot can only read and change what the Member can:

| Client Tool | What it does |
| --- | --- |
| `navigate` | Opens Assistants, API keys, Usage or Members |
| `listAssistants` | Returns the name, id and model of each Assistant |
| `openAssistant` | Returns every field of one Assistant and opens it in the editor; while the editor has unsaved changes, it does not change the page |
| `readUsage` | Returns this month's tokens, by Assistant name |
| `listAPIKeys` | Returns the name, scope and dates of each key, never its secret |
| `proposeAssistant` | Shows a new Assistant as a card in the chat, saved only when the Member selects **Accept** |
| `proposeAssistantChanges` | Shows changes to one Assistant as a card, field by field, saved only on **Accept**. It refuses an Assistant that `openAssistant` did not read in the same Conversation |
| `suggestFollowUps` | Shows two or three questions to ask next as buttons; it reads nothing |

In scripted mode, `scripts/copilotResponder.ts` plays the model by keyword, in English and French ("Show me this month's usage", "Open the Tallyfox assistant", "List my API keys", "Go to the members page", "Create an assistant named Orders helper", "Rename the Tallyfox assistant to Tallyfox helper", "Summarize this Assistant", "Suggest a clearer prompt for this Assistant", "Use dollars and not euros in the Tallyfox assistant"). The Console's suggestions all get an answer, and the answers about usage, API keys and Assistants end with follow-up questions (`suggestFollowUps`). Ctrl-C stops the service with the rest of the stack. `tsx scripts/copilotCheck.ts` checks the scripted model and the provisioned Copilot.

## The robot and its functions

A second demo page, without a chat: a robot in a room of cells, and a brain that is an Embed Assistant. The page gives the brain six functions as Client Tools (`look`, `moveTo`, `pickUp`, `drop`, `use`, `push`). The visitor types or dictates a goal, and the brain reaches it by calling them. The page shows what Embed is for a developer: a brain that calls the page's own functions, with no AI code in the page and no access to the page's systems.

```sh
pnpm --filter @wisp-embed/demo test   # the room's rules, without a model
```

It runs only against a deployed service (see above). Its Assistant is "Robot brain (demo)", with the prompt and tools of `src/robot/robotTools.ts`. Small models plan poorly: set `ROBOT_MODEL=<model id>` for `provision`.

- **The room** (`src/robot/world.ts`): six levels with keys, doors, crates, a plate and a gate; several have two solutions. Clicking a cell builds or removes a wall.
- **The page's whole integration** (`src/robot/robotHandlers.ts`): the six handlers. The page shows this file as its own source.
- **Switches**: the page refuses to run a switched-off function, and names the switched-off ones in the message it sends. The Assistant still lists all six tools, so the brain can still ask; the page has the last word.
- **One message per goal**: the goal, the functions the page runs, and the room as JSON, in a new Conversation each time.
- **Rounds**: the service allows 8 rounds of calls per message. When they run out before the level is complete, the page sends the goal again, up to 3 times.
- **Dictation**: the microphone button uses the SDK's dictation; the transcribed goal is sent at once.
