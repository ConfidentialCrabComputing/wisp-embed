# Working in wisp-embed

Wisp Embed is an assistant that companies embed in their own web product for their signed-in users, processed only inside attested TEEs. Read [CONTEXT.md](CONTEXT.md) first.

## Vocabulary

Use the terms of [CONTEXT.md](CONTEXT.md) in code, tests, docs and commit messages. A word on an `_Avoid_` line is an error.

| Term          | Avoid                             |
| ------------- | --------------------------------- |
| Organization  | customer, tenant, client, account |
| Member        | admin, user, operator             |
| End User      | user, customer, merchant          |
| Assistant     | agent, bot, widget, environment   |
| Conversation  | session, chat, thread             |
| Turn          | run, round                        |
| Session Token | session, conversation token, JWT  |

## Packages

- `packages/protocol`: zod schemas shared by the service and the clients.
- `packages/sdk`: the browser client.
- `packages/react`: React bindings.
- `packages/server`: Node helper and CLI for Organizations.
- `packages/service`: the enclave service, backed by PostgreSQL.
- `packages/console`: the web app of Members.
- `packages/widget`: the script loader and the hosted panel that put a public Assistant on a website.
- `packages/connector`: the back office side: starter packs, the staff panel, the example businesses and the WordPress extension.
- `packages/demo`: the demo.
- `packages/dapp`: a static Web3 example with a public Assistant and a read-only Client Tool, no backend.
- `packages/docs`: the docs site, built from `docs/organizations/*.md`.

## Set up

```sh
pnpm install
docker compose up -d --wait postgres
pnpm --filter @wisp-embed/service fetch-model
```

To run the widget, the back offices, the Console and a WooCommerce shop together, use `pnpm local up`. Read [docs/local-setup.md](docs/local-setup.md) first: it says what must not run at the same time. [docs/embeddable-assistants.md](docs/embeddable-assistants.md) explains how these parts work.

PostgreSQL listens on port 5441 (user and password `wisp`, database `wisp_embed`).

## Done means

Run the commands that CI runs, in this order.

```sh
pnpm lint
pnpm typecheck
pnpm build
pnpm publish:exports:check
pnpm packages:check
pnpm test
```

`pnpm typecheck` can hide an error in its output. Check its exit code.

Service tests need the database and the model from Set up.

## Code rules

- No ternary. ESLint `no-ternary` is an error.
- No `any`.
- Write `ID`, never `Id` or `id`, in names.
- camelCase only.
- No barrel files and no index files that re-export.
- `packages/protocol` and `packages/sdk` import no `node:*` module and no React. They run in browsers.
- Nothing imports from wisp-agent.
- Comments are rare. Write one only as a block comment above a function whose contract is not obvious. Never write a comment inside a function body.
- There is no formatter. Do not reformat lines you did not change.

## Docs

- `docs/organizations/*.md` goes live on merge to `main`.
- A TypeScript code block in a guide is a verbatim excerpt of a file under `packages/*/examples/`, which `pnpm typecheck` covers. The first two TypeScript code blocks of `docs/organizations/agent-guide.md` equal `packages/server/examples/quickStartBackend.ts` and `packages/react/examples/quickStartPanel.tsx`. `packages/docs/tests/examples.test.mjs` checks both, and lists the shortened blocks that are not excerpts.
- Run `docs/release-checklist.md` before publishing `guarantee.md`, `integration-requirements.md`, `quick-start.md` or `agent-guide.md`, and after every deploy that changes the catalogue, the transcription setting, the Compose file or the database schema.
- A new migration is a new file in `packages/service/migrations/`. It triggers checklist row 9, which compares every column of the migrations with the stored-in-the-clear table of the guarantee.

## Commits

Use conventional commits with a scope. Examples:

- `fix(console): align the splash steps, the usage cards and the usage table`
- `test(service): wait for the Console to finish loading before finding text`
