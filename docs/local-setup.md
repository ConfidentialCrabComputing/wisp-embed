# Run everything on this machine

For an agent or a person who has to start, change and check the widget, the back offices, the Console and the WooCommerce shop. How the parts work is in [embeddable-assistants.md](embeddable-assistants.md).

## Start

From the root of the checkout:

```sh
pnpm local up
```

That is all. The command installs the packages, starts PostgreSQL, fetches the retrieval model, builds the WordPress extension, starts the WooCommerce shop and then the stack. It returns once everything answers, and leaves everything running in the background. It exits with an error and the end of the right log when a step fails.

| Command | What it does |
| --- | --- |
| `pnpm local up` | Starts, or restarts after a change. The data stays |
| `pnpm local up --new-shop` | Also starts a second shop that was never connected, to try the first connection |
| `pnpm local up --practice` | Also starts a WordPress without a shop: a practice that takes appointments |
| `pnpm local up --prestashop` | Also starts a PrestaShop. Its first installation takes a while |
| `pnpm local up --scripted` | A fixed model, a separate database, no wisp-proxy and no shop. For checks that must not cost tokens |
| `pnpm local status` | Lists the addresses. Exits with an error when one is down |
| `pnpm local down` | Stops everything except PostgreSQL. The data stays |

You need Node 22, pnpm, Docker running, and an env file.

### The env file

The command takes the first one that exists: `--env-file <path>`, `DEMO_ENV_FILE`, `.env` of this checkout, `.env` of the main checkout when this one is a git worktree.

| Name | Needed |
| --- | --- |
| `MEMBER_JWT_ISSUER`, `MEMBER_JWKS_URL`, `MEMBER_JWT_AUDIENCE`, `CONSOLE_ORIGINS`, `VITE_CLERK_PUBLISHABLE_KEY`, `CLERK_LINKED_ORG` | Always |
| `PROXY_URL`, `PROXY_SERVICE_CREDENTIAL` | Without `--scripted` |
| `DEMO_CLERK_MEMBER_USER_ID` | To link the Console to the local Organization on the first start |

The values are real credentials. Never print them, never copy the file into the checkout, and never paste them into an answer. The command names what is missing without showing any value. When you have no env file, ask for its path.

## Addresses

| Address | What | Sign in |
| --- | --- | --- |
| `http://localhost:4500` | A guide in French: every address, trials to do, documents | |
| `http://localhost:5190/install` | The Console | Clerk |
| `http://localhost:4511` to `4516` | Six example businesses. Their back office is under `/office` | Choose a name |
| `http://localhost:4501`, `http://localhost:4502` | Two plain test shops | |
| `http://localhost:8480` | The WooCommerce shop | `owner`, `manager` or `clerk`, with the same word as password |
| `http://localhost:8025` | Every e-mail of the shop. Nothing leaves the machine | |
| `http://localhost:8490`, `http://localhost:8031` | The shop that was never connected, and its mailbox | Same as above |
| `http://localhost:8470` | The WordPress without a shop. `manager` is an editor without rights on the appointments | `owner`, `manager` or `clerk`, with the same word as password |
| `http://localhost:8460/admin-local/` | The PrestaShop. Its mailbox is `http://localhost:8035` | `owner@shop.example` with `owner-local-1`, `manager@shop.example` with `manager-local-1` |
| `http://localhost:4400` | The panel host. Each installation has a port from 4401 to 4464 | |
| `http://127.0.0.1:8795` | The service. It answers on the encrypted channel, so most plain requests get 404 | |

`clerk` has no right on the shop. It is there to check refusals.

## Connect a shop

A new WooCommerce shop is not connected. This part needs a person, because of the sign-in and the fingerprint:

1. Open `http://localhost:8480/wp-admin/admin.php?page=wisp-embed` and press **Connect to Wisp**.
2. Sign in to the Console. A new person presses **Set up my shop** and confirms with the device. A Member of the linked Organization chooses the key file `packages/widget/.local/real-enrollment-key.pem`.
3. Back on the shop, press **Show it to my visitors**.

After an update of the extension, the same page offers **Update my assistants**, with the same steps.

An agent cannot do step 2 with real accounts: Clerk checks for bots at sign-up. Do not try to get around it. Ask the person, or use a stand-in for Clerk in a separate copy, and say so in your report.

## After a change

| You changed | Do |
| --- | --- |
| `packages/console` | Nothing. Vite serves it live |
| PHP of the extension or of the module | Nothing. The folders are mounted. Raise `VERSION` when `Store.php` changes a table |
| PHP in `packages/connector/php`, shared by both platforms | `pnpm local up`. The build copies it into each one, under `shared/`. Never edit the copies |
| A pack: tools or prompts | `pnpm local up`, raise `TOOLS_VERSION` in `wisp-embed.php`, then **Update my assistants** in the shop. The example businesses update alone |
| `packages/widget`, `packages/connector`, `packages/service`, `packages/protocol` | `pnpm local up` |
| A migration | `pnpm local up`. It runs on start and cannot be taken back, so back up first |

Four rules avoid most lost time:

- **Do not build `packages/widget` or `packages/connector` while the stack runs.** The panel host reads its list of files when it starts, so open Assistants stop working. `pnpm local up` stops, builds and starts in the right order.
- **One checkout at a time.** The ports are fixed. The command refuses to stop what another checkout started, and names its folder. Do not kill it: a person may be using it.
- **The shop belongs to a checkout too.** It mounts the extension of the one that started it. `pnpm local down` there frees it.
- **Somebody may have changed the data by hand**, such as a price in the shop. Look before you reset anything.

## Where the state is

| What | Where |
| --- | --- |
| Keys and IDs of the local Organization | `packages/widget/.local/real.json`, `scripted.json`. Secret |
| Enrollment key of the local Organization | `packages/widget/.local/real-enrollment-key.pem`. Secret |
| Data of the example businesses | `packages/widget/.local/business-*.json` |
| Assistants, Conversations, usage | PostgreSQL on port 5441, databases `wisp_embed_widget` and `wisp_embed_widget_scripted` |
| The shops | Docker volumes of the projects `wisp-embed-wordpress` and `wisp-embed-new-shop` |
| Logs | `packages/widget/.local/logs/`: `stack.log`, `guide.log`, and one per step |

`real.json` and the database belong together: the root key in the file opens the rows. Losing one makes the other useless.

Back up before a risky change:

```sh
mkdir -p packages/widget/.local/backup
docker exec wisp-embed-postgres pg_dump -U wisp -Fc wisp_embed_widget > packages/widget/.local/backup/widget.dump
cp packages/widget/.local/real.json packages/widget/.local/backup/
```

These commands delete data. Ask the person first:

```sh
docker compose -f packages/connector/wordpress/compose.yaml down -v
docker exec wisp-embed-postgres dropdb -U wisp wisp_embed_widget && rm packages/widget/.local/real.json
```

The first removes the shop. The second removes the local Organization with its Assistants and Conversations, and the next start makes new ones.

## Check your work

```sh
pnpm lint
pnpm typecheck; echo $?
pnpm --filter @wisp-embed/console test
pnpm --filter @wisp-embed/widget test
pnpm --filter @wisp-embed/connector test
```

`pnpm typecheck` can hide an error in its output, so read the exit code. The tests of the service need PostgreSQL. A branch with a migration runs them on its own database, with `TEST_DATABASE_URL`.

The checks below run against real processes.

| Check | Needs |
| --- | --- |
| `pnpm --filter @wisp-embed/widget exec tsx scripts/businessCheck.ts` | `pnpm local up --scripted` |
| `pnpm --filter @wisp-embed/widget exec tsx --require ../service/tests/helpers/zstdShim.cjs scripts/browserCheck.ts` | `pnpm local up --scripted` |
| `pnpm --filter @wisp-embed/connector exec tsx scripts/shopCheck.ts` | A new shop that no Wisp connected. It changes the whole shop |
| `pnpm --filter @wisp-embed/connector exec tsx scripts/linkCheck.ts` | The same shop, after `shopCheck.ts` |
| `pnpm --filter @wisp-embed/connector exec tsx scripts/siteCheck.ts` | A new WordPress without a shop, started with `WISP_SITE=practice` |
| `pnpm --filter @wisp-embed/connector exec tsx scripts/prestaCheck.ts` | A new PrestaShop, started with `packages/connector/prestashop/setup.sh` |

Never run the last four on port 8480, 8470 or 8460. Start a shop for them, and remove it afterwards:

```sh
export COMPOSE_PROJECT_NAME=wisp-embed-shopcheck WISP_SHOP_PORT=8481 WISP_MAILBOX_PORT=8026
packages/connector/wordpress/setup.sh
pnpm --filter @wisp-embed/connector exec tsx scripts/shopCheck.ts
pnpm --filter @wisp-embed/connector exec tsx scripts/linkCheck.ts
docker compose -f packages/connector/wordpress/compose.yaml down -v
```

For a change on screen, also look at the page at 1366 and 390 pixels wide, and check that nothing moves while it loads.

### Drive it with a browser

- Chromium asks for a permission before a page on localhost calls another port. Start it with `--disable-features=LocalNetworkAccessChecks`.
- The widget and the staff panel are in a shadow root, and the conversation of a visitor is in a frame. Playwright reads all of them with its own selectors.
- A fingerprint can be simulated with `WebAuthn.addVirtualAuthenticator` of the DevTools protocol.
- With the real model, an answer takes a few seconds. Wait until the button **Stop** is gone, not for a fixed time.
- One person has two answers at a time at most. For questions in parallel, use several people.

## A second copy beside the first

Two agents, or an agent and a person, need two copies. A git worktree alone is not enough, since the ports are constants. Copy the checkout without `node_modules`, `dist` and `.local`, then change these everywhere in the copy:

| Constant | Files |
| --- | --- |
| Panel host 4400 and ports 4401 to 4464 | `packages/protocol/src/panelOrigin.ts`, `packages/widget/scripts/build.ts`, `compose.yaml` of the shop, `scripts/local.sh` |
| Service 8795, Console 5190 | `packages/widget/scripts/localStack.ts`, `build.ts`, `compose.yaml` of the shop, `scripts/local.sh` |
| Sites 4501, 4502, 4511 to 4516, guide 4500 | `packages/widget/demo/`, `guide/`, `scripts/`, `scripts/local.sh` |
| Shops 8480, 8490, mailboxes 8025, 8031 | `compose.yaml` of the shop, `localStack.ts`, `scripts/local.sh` |
| Database `wisp_embed_widget` | `packages/widget/scripts/localStack.ts` |
| Shops 8470 and 8460, mailboxes 8037 and 8035, projects `wisp-embed-practice` and `wisp-embed-prestashop` | `scripts/local.sh`, `packages/connector/prestashop/compose.yaml` |
| Docker projects `wisp-embed-wordpress`, `wisp-embed-new-shop` | `compose.yaml` of the shop, `scripts/local.sh` |

PostgreSQL is shared by all copies. Remove the database and the Docker projects of your copy when you are done, and only yours.

## When it does not work

| You see | Do |
| --- | --- |
| `port … belongs to process …` | Another checkout runs. Ask before you stop it, then run `pnpm local down` in its folder |
| `the shop … runs from …` | Same, for the shop |
| `Docker does not run` | Start Docker |
| `the stack did not start`, with `attestation did not verify` | wisp-proxy did not prove its code, or the network is down. Try again, or work with `--scripted` |
| The bubble does not open after a build | Something was built while the stack ran. `pnpm local up` |
| WordPress says **Nobody sees it now** | Someone paused the Assistant in the Console, or the stack is down. `pnpm local status` |
| The Assistant of the team lacks a tool that the code has | **Update my assistants** in the shop |
| A site shows no widget | Open it with `#wisp-check` at the end of the address. A small window names the step that fails |
