# Wisp Embed Console

A single-page app where Members of an Organization sign in through Clerk, manage membership with Clerk's components, list, create and configure Assistants, manage each Assistant's Knowledge Base, request, list and revoke API keys, and read this month's usage. The service gives every approved Member the same rights; in Clerk, only an Admin invites and removes Members. The Console calls the service's backend API through the encrypted channel, with the Member's Clerk token sealed inside each request.

## Running

```sh
VITE_CLERK_PUBLISHABLE_KEY=pk_… VITE_SERVICE_URL=http://127.0.0.1:8787 pnpm --filter @wisp-embed/console dev
pnpm --filter @wisp-embed/console build
```

| Variable                     | Meaning                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `VITE_CLERK_PUBLISHABLE_KEY` | The Clerk instance's publishable key. The Console holds no Clerk secret key.                                  |
| `VITE_SERVICE_URL`           | The Embed service. Attestation verification is off only when its host is `localhost`, `127.0.0.1` or `[::1]`. |
| `VITE_OPERATOR_CLERK_ORGANIZATION_ID` | Optional. The Operators' Clerk Organization, the same value as the service's `OPERATOR_CLERK_ORGANIZATION_ID`. Its Members see the Operator views. |
| `VITE_COPILOT_ASSISTANT_ID` | Optional. The Console Copilot's Assistant ID, the same value as the service's `COPILOT_ASSISTANT_ID`. Unset, the Console shows no Copilot. |

The service must list the Console's origin in `CONSOLE_ORIGINS` and set `MEMBER_JWT_ISSUER`, `MEMBER_JWKS_URL` and `MEMBER_JWT_AUDIENCE` (see the service README).

## Running the whole stack locally

This runs the Console against a local service, with a Clerk development instance and seeded data. It needs four parts: PostgreSQL, the dstack simulator, the service on `127.0.0.1:8787` and the Console on `http://localhost:5173`.

1. **Clerk.** Use a development instance (`pk_test_…`); a production instance refuses `localhost`. Set it up as in [Clerk settings](#clerk-settings), with the `wisp-embed-console` JWT template. Note the publishable key, the Frontend API URL (`https://<instance>.clerk.accounts.dev`), the `org_…` ID of a Clerk Organization you belong to, and your `user_…` ID (in the Clerk dashboard, or `window.Clerk.user.id` in the browser console once signed in).
2. **PostgreSQL and the dstack simulator.**
   ```sh
   docker compose up -d --wait postgres
   npx phala simulator start
   ```
   `phala simulator start` needs `wget` (`brew install wget`). Without it, start the binary that the CLI installed, from its folder: `cd ~/.phala-cloud/simulator/dstack-simulator-<version>-<platform> && ./dstack-simulator`. Its socket is `dstack.sock` in that folder.
3. **The service.** Create `packages/service/.env`. Git ignores this file: never commit it.
   ```sh
   DATABASE_URL=postgres://wisp:wisp@127.0.0.1:5441/wisp_embed
   ROOT_KEY=<openssl rand -hex 32>
   OPERATOR_TOKEN=<openssl rand -hex 24>
   DSTACK_ENDPOINT=<the simulator folder>/dstack.sock
   MEMBER_JWT_ISSUER=https://<instance>.clerk.accounts.dev
   MEMBER_JWKS_URL=https://<instance>.clerk.accounts.dev/.well-known/jwks.json
   MEMBER_JWT_AUDIENCE=wisp-embed-console
   CONSOLE_ORIGINS=http://localhost:5173
   PROXY_URL=http://127.0.0.1:9
   PROXY_ATTESTATION=off
   PROXY_SERVICE_CREDENTIAL=<openssl rand -hex 24>
   ```
   Then run `pnpm --filter @wisp-embed/service start`. It reads `.env` and applies the migrations. With this `PROXY_URL`, Turns fail with `modelUnavailable`; the Console does not need them. `PROXY_SERVICE_CREDENTIAL` has at least 32 printable characters and no dot. Keep the same `ROOT_KEY`: with another one, the stored keys and data cannot be read. The service no longer reads `OIDC_*` or `PROXY_REFRESH_TOKEN`.
4. **An Organization linked to Clerk, with data.** The operator route no longer links a Clerk Organization. The seed script creates an Organization, links it to your Clerk Organization, approves you as its first Member, and adds Assistants, API keys, Knowledge Base files and usage:
   ```sh
   cd packages/service
   set -a; . ./.env; set +a
   npx tsx scripts/seedConsoleStates.ts --clerk-organization-id org_… --clerk-issuer "$MEMBER_JWT_ISSUER" --clerk-member-user-id user_…
   ```
   A Clerk Organization is linked once: a second run with the same `org_…` stops with "This Clerk organization is already linked".
5. **The Console.**
   ```sh
   VITE_CLERK_PUBLISHABLE_KEY=pk_test_… VITE_SERVICE_URL=http://127.0.0.1:8787 pnpm --filter @wisp-embed/console dev --port 5173 --strictPort
   ```
   Open `http://localhost:5173` and sign in. Attestation verification is off because the service is on `127.0.0.1`.

| Symptom | Probable cause |
| --- | --- |
| The service does not start, with a zod error | A variable is missing or wrong; the message names it |
| `attestation_unavailable` at the handshake | The simulator does not run, or `DSTACK_ENDPOINT` is not its socket |
| 401 `unauthenticated` after sign-in | The JWT template name or audience is wrong, or the origin is not in `CONSOLE_ORIGINS` |
| 403 `clerkOrganizationNotLinked` | Step 4 did not run for the active Clerk Organization |
| 503 `memberAuthUnavailable` | `MEMBER_JWKS_URL` is wrong or cannot be reached |

## Locations

Each screen has its own path. The Console changes the path with the History API, so the browser's back and forward buttons and deep links work, also after sign-in:

| Path                                       | Screen                                   |
| ------------------------------------------ | ---------------------------------------- |
| `/assistants`                              | The first Assistant, on its instructions, or a new one |
| `/assistants/{assistantID}/instructions`   | Its name, model and instructions         |
| `/assistants/{assistantID}/knowledge-base` | Its Knowledge Base, and only that        |
| `/assistants/{assistantID}/appearance`     | How visitors see it, with a preview. For an Assistant for visitors |
| `/assistants/{assistantID}/install`        | Whether it is live, its script, its sites, and what only developers need |
| `/assistants/{assistantID}/settings`       | Spending limits, retention, who can read a conversation, page actions, voice and files, Client Tools, allowed addresses |
| `/install`                                 | Every site, and the form that adds one   |
| `/house-style`                             | What all the sites of the Organization share: its name in the widget, rules, and the start of a new site |
| `/api-keys`                                | API keys                                 |
| `/usage`                                   | Usage                                    |
| `/members`                                 | Clerk's Organization profile and members |
| `/connect`                                 | Sets up the site whose extension opened the Console, on one page with one button. Its request is kept for the tab, through sign-in. Where the service offers self-service, a new person sets up the Organization and the site with the same press |
| `/disconnect`                              | Turns off the installation of a site and revokes its Back-Office Key, when the extension asks |
| `/enrollment-key`                          | Recovery key and enrollment key rotation |
| `/organizations`                           | Operator: every Organization             |
| `/operator/usage`                          | Operator: usage of every Organization    |

Any other path goes to `/assistants`. The host must serve `index.html` for each of these paths; `vite` and `vite preview` do. Clerk's sign-in and Organization profile use hash routing (`#/…`) inside these paths, and sign-in returns to the path that was open.

## Operator views

When the active Clerk Organization is `VITE_OPERATOR_CLERK_ORGANIZATION_ID`, the Console shows only the Operator views and the Members page, named Operators there. A customer Organization never shows them. The service checks every request, so hiding a view protects nothing by itself.

- **Organizations** starts with **Requests**: each Organization that a customer's `init` asked for and that Wisp has not approved yet. A request shows its name, Organization ID (with Copy), Clerk Organization, request date and the fingerprint of its enrollment public key (eight groups of four hex digits). Before approving, the Operator compares the fingerprint with the customer over a channel they already trust. **Approve** sends the monthly token limit (`POST /v1/operator/organizations/{organizationID}/approval`); the Organization then moves to the table and its first API key works. **Reject** asks for confirmation, then deletes the request and its key (`DELETE /v1/operator/organizations/{organizationID}/request`). When the service answers 404 or 409 (`organizationAlreadyApproved`), or the answer is lost, the Console reloads the list and says so.
- The table below lists the approved Organizations with their ID, monthly token limit, Clerk Organization (read-only) and creation date. Each row edits the monthly limit. The form creates an Organization from a name, a monthly token limit and an enrollment public key, then shows the Organization ID to send back. When the answer to a creation is lost, the Console reloads the list and asks the Operator to check it before creating again.
- **Usage** shows the tokens of one UTC month per Organization, Assistant and model.

The Operator never gets an API key or another Organization secret, and cannot link a Clerk Organization: the customer's `link-console` command does it.

## Access states

With no Clerk Organization open, the Console offers **Create an Organization**: one wizard (name, keys, passkey, API key). When the request is sent it first makes a Clerk Organization with that name, then requests the Wisp Organization and links the two with the enrollment key still in memory; Try again reuses the Clerk Organization. Its last step opens the Clerk Organization, which waits for approval. **Already set up Wisp with the CLI? Link it** asks for a name, makes the Clerk Organization with it and opens the link steps below.

When the service refuses the signed-in Member for one of these reasons, the Console shows a full-screen state instead of the Organization's screens, without the Copilot. **Check again** opens the screens again.

| Service answer                      | State                                         | What it says                                                                                                                                                                                                          |
| ----------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 403 `memberPendingApproval`         | Your access waits for approval                | The holder of the Organization's enrollment key approves each Member. It shows the signed-in user's Clerk user ID with Copy, and lets a Member who holds the enrollment key file approve themself. |
| 403 `organizationPendingApproval`   | Wisp has not approved this Organization yet   | Wisp approves the request that `init` sent. There is nothing to do but wait.                                                                                                                                          |
| 403 `clerkOrganizationNotLinked`    | Set up Wisp for the Clerk Organization        | No Organization uses this Clerk Organization. It offers **Continue setup**, the same wizard named after the Clerk Organization, and, for an Organization set up with the CLI, **Link it**. **Link it** asks for the Wisp Organization ID, then a passkey or the enrollment key file, then shows the Clerk Organization ID and the signed-in user ID before it links them. It approves the signed-in user as the first Member. |

## Hosting

The Console is served from Vercel at `https://embed.usewisp.io`, as a project whose Root Directory is `packages/console`. `vercel.json` in this directory installs only the Console and its workspace dependencies, serves `index.html` for every path and forbids framing.

The project needs these environment variables:

| Variable                     | Value                                                                                                                                         |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_SERVICE_URL`           | `https://api.embed.usewisp.io`                                                                                                                |
| `VITE_CLERK_PUBLISHABLE_KEY` | The publishable key of the Clerk instance named in the service's `MEMBER_JWT_ISSUER`.                                                         |
| `VITE_OPERATOR_CLERK_ORGANIZATION_ID` | The `org_…` ID of "Wisp Embed Operators", the same as the service's `OPERATOR_CLERK_ORGANIZATION_ID`. |
Whoever can deploy this project can change the code Members run, and so reach what a Member can. Keep its access narrow.

## Clerk settings

In production the Console signs in with the Wisp App's Clerk application (`clerk.auth.usewisp.io`), so one account reaches every Wisp product. The instance is shared: every setting below also applies to the Wisp App, whose users have no Organization. Three settings would break it and stay as they are: _Membership required_ (a user without an Organization would get a pending session), multi-factor authentication (the mobile sign-in does not handle a second factor) and the Paths (the Wisp site's sign-in returns through them). In development, use any Clerk development instance with the same settings. The service reads the issuer and the JWKS from `MEMBER_JWT_ISSUER` and `MEMBER_JWKS_URL`.

The Wisp App's services accept only the audience of the `wisp-proxy` JWT template, and this service accepts only the template below, so a token of one product gives nothing in the other. Whoever administers this Clerk application or holds its secret key can sign in as a Member.

1. **JWT template** named `wisp-embed-console`, signed RS256 by the instance, with a lifetime of at most 5 minutes and these claims:
   ```json
   {
     "aud": "wisp-embed-console",
     "o": { "id": "{{org.id}}" },
     "act": "{{session.actor}}"
   }
   ```
   The audience matches `MEMBER_JWT_AUDIENCE`. `act` is `null` except during impersonation, and the service refuses any token whose `act` is not `null`.
2. **Authorized party**: Clerk sets `azp` to the origin of the page that asks for the token. The Console's origin must equal an entry of `CONSOLE_ORIGINS`, so that `azp` is accepted.
3. **Sign-up mode: Public**. A new customer admin creates an account to reach the Console. An account gives nothing by itself: the service answers only for a Clerk Organization that an enrollment key or one of its passkeys linked, and only to the Members that this key or its passkeys approved.
4. **Organizations**: enabled; personal accounts on (_Membership optional_); _Allow new members to create organizations_ on. A signed-in user with no active Organization sees **Choose an Organization**, and the customer's admin creates its Clerk Organization there.
5. **Roles**: keep `org:admin` as the Creator role. Clerk requires `org:sys_profile:delete` on the Creator role, so it cannot be the Member role. The admin who creates a Clerk Organization holds `org:admin` in it. Set `org:member` as the default role for new members. On `org:member`, enable only _Read members_ (`org:sys_memberships:read`). Roles belong to the instance, so _Manage members_ on `org:member` would let every member of any Wisp Organization remove the others. Only an Admin invites and removes Members and changes a role, and an Admin can make another Member an Admin. No Clerk role gives access to the service: only the holder of the enrollment key or one of its passkeys approves a Member.
6. **Operators**: create one Clerk Organization named "Wisp Embed Operators" and invite only Wisp's Operators. The instance has no multi-factor authentication, so an Operator's sign-in is as strong as their email or Google account: keep the Operators few. Put its `org_…` ID in the service's `OPERATOR_CLERK_ORGANIZATION_ID` and in `VITE_OPERATOR_CLERK_ORGANIZATION_ID`. Never link it to an Organization; the service refuses it.
7. **Paths**: unchanged, they lead to the Wisp site. So the invitation link opens Clerk's Account Portal and then the Wisp site, not the Console. The invited person opens the Console themself: the session is the same, and a pending invitation shows there with **Join**.

## Provisioning an Organization

1. The customer runs `init`. The Operator approves its request in **Requests**.
2. The customer's admin signs in to the Console and creates the Clerk Organization from the Organization switcher. The Clerk application must allow users to create Organizations (see Clerk settings).
3. The Console shows **Set up Wisp** (403 `clerkOrganizationNotLinked`). The admin runs the `link-console` command it shows, on the machine that holds the enrollment key. This links the Clerk Organization and approves the admin as its first Member.
4. Each later Member joins the Clerk Organization by invitation, and sees **Your access waits for approval** until the holder of the enrollment key runs `approve-member`.

The Operator no longer creates or links Clerk Organizations, and the Operator and Members never receive a key.

## Onboarding and keys in the browser

Each `embed-server` command also exists in the Console. The browser makes the keys with WebCrypto (Ed25519), signs the request, and sends it through the attested channel with no credential, like the CLI. Only public keys and signatures leave the browser; the first API key's secret leaves only inside the sealed channel. The Console never puts a private key in `localStorage`, `sessionStorage`, IndexedDB, a URL or a log: it keeps it in memory for the operation only. The key files are PKCS#8 PEM, the format the CLI writes, so both tools read each other's files. A flow that signs asks for the Wisp Organization ID (the one in `organization.json`, or the one shown at creation) and the key file, and shows the key's fingerprint before anything is sent.

- **Create an Organization** (the **Choose an Organization** and **Set up Wisp for** screens, `init`): a name, then the browser makes the enrollment key, the recovery key and the first API key secret. On **Set up Wisp for**, the Organization takes the name of the Clerk Organization, so the wizard starts at the keys. Right after the request, the enrollment key still in memory links the new Organization to that Clerk Organization and approves the signed-in user as its first Member, with no other action; the Console then shows the wait for Wisp's approval. If that link fails, the Console asks for it as before, with the Organization ID already set. The Member must download `enrollment-key.pem` and `recovery-key.pem` and tick **I saved both files** before anything is sent. Keep the enrollment key safe; store the recovery key offline. An optional **Passkey** step follows the request: **Add a passkey** makes one and signs its registration with the enrollment key still in memory, so no file is loaded again; **Skip** goes on without one. The **API key** step then shows the Organization ID, the enrollment key fingerprint to send to Wisp over a channel you trust, and the API key once, with **Copy** and **Continue**. The key works once Wisp approves. When a passkey was added and the link is left to the Member, it chooses **A passkey** first. After a lost answer, **Try again** sends the same keys and secret; the service answers 200 with the same IDs.
- **Sign with** (passkeys): the Console link, Member approvals and key approvals offer **A passkey** and **The enrollment key file** when the browser supports WebAuthn. **A passkey** is the default when the Console reads that the Organization has one, or after a passkey was added during the creation; else **The enrollment key file** is the default. A passkey assertion's challenge is the SHA-256 of the signed message. The passkey is discoverable and bound to the Console's site; its account name is the Organization ID, never the Organization name. **Enrollment key**, **Passkeys** lists the passkeys, and adds or removes one with the enrollment key file: a passkey cannot manage passkeys, replace a key or set the recovery key.
- **Set up Wisp** (`link-console`): **Link it** takes the Wisp Organization ID, then a passkey or the enrollment key file, shows the Clerk Organization ID and the signed-in user ID, and links them. The workspace opens again.
- **Approve a key** (`approve`, `reject`): in **API keys**, **Approve** on a pending key opens a dialog. It shows the name, reach, requester, request date and key ID from the key list. **Approve** signs that exact name and reach with a passkey or the enrollment key file, then shows the secret once. **Reject** removes the request. The service refuses the decision if the request changed.
- **Members** (`approve-member`, `remove-member`): the service lets in only the Members that the enrollment key or a passkey approved. **Approve or remove Members in the browser** takes a passkey or the key file; each Member row then has **Approve** and **Remove**, confirmed with the Member's Clerk user ID. **Invite**, the role choice, **Remove from Organization** and the pending invitations show only to a Member who holds Clerk's _Manage members_ permission (`org:sys_memberships:manage`); the others see each role as text.
- **Enrollment key** (`recovery-key`, `rotate`): **Set the recovery key** signs with the enrollment key and sets a new recovery key, after the Member downloads `recovery-key.pem`. When a recovery key is already set, the service refuses (403 `recoveryKeyLocked`): only the recovery key can replace it. **Replace the enrollment key** signs with the current enrollment key, or with the recovery key when the enrollment key is lost, and can also revoke every API key. With the recovery key it can also set a new recovery key. The Member downloads the new files before the change is sent; the old enrollment key file is then useless and must be deleted.

Trust: Wisp serves the page that does this, so whoever deploys the Console can change the code that holds the keys, and the code that chooses what a passkey signs. The code is open source. Who prefers not to trust the served page uses the `embed-server` commands from a pinned npm version on their own machine.

## What a Member can do

- List Assistants in two groups, for site visitors (`noBackend`) and for people who sign in. A green dot marks the ones that answer on a site: the site is on and allowed, and public access is on. It does not check that the look is published, which would take one request per Assistant; **Install** does.
- Edit one Assistant over several tabs. **Instructions** and **Settings** are one document and one draft: what is typed stays when the Member changes tab, a mark on the tab says that it is not saved, and a bar at the foot of the page names what a save changes. An unsaved look and a running upload also stay when the Member changes tab. Opening another Assistant asks before it discards anything.
- Turn a `noBackend` Assistant on and pause it (public access) in **Install**, whose first line says whether it is live, and else the one thing to do next.
- Create an Assistant with one `POST`, and save a whole document with one `PUT`: name, prompt template (Prompt Variables are derived from its `{{slots}}`), Client Tools (name, description, JSON Schema parameters checked locally, timeout 1–120 seconds), model with price and regions, the four limits, retention (at least 15 minutes), allowed origins and dictation. The next Turn uses the saved document; the last save wins. The Console shows sizes, times and retention in human units, and tokens with about how many conversations they allow (40,000 tokens each).
- See when the Assistant's model was withdrawn, and the stored replacement model. **Keep** saves the Assistant and clears the notice.
- Open an Assistant's Knowledge Base: see each file's name, size, upload time and state (indexing, indexed or indexing failed), never its content or passages. Choose or drop text (`.txt`), Markdown (`.md`, `.markdown`) or HTML (`.html`, `.htm`) files of at most 5 MB each: they are sent at once, one after another. The Console refuses other formats, larger files and files that are not UTF-8 text before it sends them, and shows the service's refusals: format, file size, and a full Knowledge Base (50 MB or 1,000 files per Assistant). While a file is indexing, the Console reads the list again 2 seconds after each read, and stops when no file is indexing, the Member leaves the screen, or the service refuses the read with 401, 403 or 404. Other refusals and unknown outcomes are shown, and polling continues. A failed file has a delete action and no retry. Deletion asks for confirmation.
- List the API keys, with their name, reach (`All Assistants`, the Assistant names, or `Deleted Assistant`), state, who created each key (`Backend`, or the name of the Member), creation time and last use (`Never` when unused), and revoke an active key after confirmation. **Request key** asks for a key with a name and a reach (every Assistant, or the chosen ones). The service answers 202 with a pending key that has no secret. The Console says that the request expires after 24 hours, and the holder of the Organization's enrollment key approves it in the browser with the key file. The secret shows once, after the approval. The Console never shows a terminal command: the `embed-server` CLI stays available for those who prefer to approve on their own machine. The list shows a pending key as `Pending approval` with its expiry, and **Cancel request** deletes it. An expired request leaves the list. When the Organization already has 20 pending keys, the Console says so (409 `tooManyPendingKeys`). When the answer to a request is lost, the Console reloads the list and asks the Member to check it and cancel a request they do not recognize. The service refuses to revoke the last active key that reaches every Assistant (409 `lastFullAccessKey`); a pending key does not count. The Console tells the Member to get another such key first.
- Read this month's usage: input, output and total tokens per Assistant (`Deleted Assistant` for Assistants deleted this month, so the rows add up), and the Organization's monthly limit, used tokens and remaining tokens, for the UTC calendar month. Remaining tokens come from the service, which also subtracts the tokens held by running Turns. Each row and the used tokens show an estimated cost in USD, at the catalogue price of the Assistant's current model; cached input tokens count at the cached rate. A deleted Assistant has no model, so its cost shows `—` and the total leaves it out. There is no chart, no cached-token column and no dictation time.

Each screen reads its data again when the person comes back to the page (the tab shows again or the window takes the focus; one return counts once within two seconds) and on **Refresh** in its heading. A refresh keeps what is on the screen until the new data arrives. In the Assistant editor it updates the list, and replaces the open Assistant only when it has no unsaved change.

Until the access check and the first Assistant list are done, the Console shows one full-page loading screen with its steps (signing in, checking access, loading the Assistants) instead of the sidebar and an empty screen.

When the channel cannot confirm a result (`requestRejected`, `responseLost`, `streamBroken`), the Console never repeats the request. After an uncertain create it reloads the list; after an uncertain save it reloads the Assistant before it allows another save. Each selected file gets one `fileID` (`PUT` is idempotent for the same `fileID`); after an uncertain upload the Console reads the list: a listed file is uploaded, an absent file can be sent again with the same `fileID` by the Member, and an unreadable list keeps uploads locked until the Member selects **Check again** on that file. After an uncertain deletion, revocation or cancellation the Console reads the list: an absent item is gone, a present item can be deleted or revoked again. A 404 for the file or key counts as done.

Switching Organization or signing out discards every screen, draft, poll and pending result of the previous Organization and closes its channel. The Console records the Organization of each history entry; a Knowledge Base path of another Organization, after a switch or through Back, is replaced by `/assistants`. A Knowledge Base screen also drops the results of another Assistant.

There is no Assistant deletion, version, change log, playground or Conversation view. The Clerk role (`org:admin` or `org:member`) changes nothing in the service.

## Tests

```sh
pnpm --filter @wisp-embed/console test:coverage
pnpm --filter @wisp-embed/service exec vitest run tests/integration/console*.test.tsx tests/integration/members.test.ts
```

Component tests mock Clerk's React module only. The service suites render the Console against the in-process service, PostgreSQL, the real Knowledge Base indexer and locally signed Member tokens. Before a release, check Clerk's real invitation, removal and impersonation flows on a development instance.
