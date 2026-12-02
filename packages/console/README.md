# Wisp Embed Console

A single-page app where Members of an Organization sign in through Clerk, manage membership with Clerk's components, list, create and configure Assistants, manage each Assistant's Knowledge Base, request, list and revoke API keys, and read this month's usage. All Members are equal. The Console calls the service's backend API through the encrypted channel, with the Member's Clerk token sealed inside each request.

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

The service must list the Console's origin in `CONSOLE_ORIGINS` and set `MEMBER_JWT_ISSUER`, `MEMBER_JWKS_URL` and `MEMBER_JWT_AUDIENCE` (see the service README).

## Locations

Each screen has its own path. The Console changes the path with the History API, so the browser's back and forward buttons and deep links work, also after sign-in:

| Path                                       | Screen                                   |
| ------------------------------------------ | ---------------------------------------- |
| `/assistants`                              | Assistants and their editor              |
| `/assistants/{assistantID}/knowledge-base` | The Knowledge Base of one Assistant      |
| `/api-keys`                                | API keys                                 |
| `/usage`                                   | Usage this month                         |
| `/members`                                 | Clerk's Organization profile and members |
| `/organizations`                           | Operator: every Organization             |
| `/operator/usage`                          | Operator: usage of every Organization    |

Any other path goes to `/assistants`. The host must serve `index.html` for each of these paths; `vite` and `vite preview` do. Clerk's sign-in and Organization profile use hash routing (`#/…`) inside these paths, and sign-in returns to the path that was open.

## Operator views

When the active Clerk Organization is `VITE_OPERATOR_CLERK_ORGANIZATION_ID`, the Console shows only the Operator views and the Members page, named Operators there. A customer Organization never shows them. The service checks every request, so hiding a view protects nothing by itself.

- **Organizations** lists every Organization with its ID, monthly token limit, Clerk link and creation date. It creates an Organization from a name, a monthly token limit, the enrollment public key that the Organization's backend sends, and an optional Clerk Organization ID, then shows the Organization ID to send back. Each row edits the monthly limit and links a Clerk Organization. When the answer to a creation is lost, the Console reloads the list and asks the Operator to check it before creating again.
- **Usage** shows the tokens of one UTC month per Organization, Assistant and model.

The Operator never gets an API key or another Organization secret. Create the customer's Clerk Organization and invite its first Member in the Clerk dashboard, then link its `org_…` ID here.

## Hosting

The Console is served from Vercel at `https://embed.usewisp.io`, as a project whose Root Directory is `packages/console`. `vercel.json` in this directory installs only the Console and its workspace dependencies, serves `index.html` for every path and forbids framing.

The project needs these environment variables:

| Variable                     | Value                                                                                                                                         |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_SERVICE_URL`           | `https://api.embed.usewisp.io`                                                                                                                |
| `VITE_CLERK_PUBLISHABLE_KEY` | The publishable key of the Clerk instance named in the service's `MEMBER_JWT_ISSUER`.                                                         |
| `VITE_OPERATOR_CLERK_ORGANIZATION_ID` | The `org_…` ID of "Wisp Operators", the same as the service's `OPERATOR_CLERK_ORGANIZATION_ID`. |
Whoever can deploy this project can change the code Members run, and so reach what a Member can. Keep its access narrow.

## Clerk settings

Use a separate Clerk application for the Console, in development and in production. Do not use the Wisp App's application: restricted sign-up, required Organizations and the role settings below would break the Wisp App. The service reads the issuer and the JWKS of this application from `MEMBER_JWT_ISSUER` and `MEMBER_JWKS_URL`.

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
3. **Sign-up mode: Restricted**. People join only through an Organization invitation.
4. **Organizations**: enabled; personal accounts off (_Membership required_); _Allow new members to create organizations_ off. Wisp's operator creates each Clerk Organization.
5. **Roles**: keep `org:admin` as the Creator role. Clerk requires `org:sys_profile:delete` on the Creator role, so it cannot be the Member role. Nobody holds `org:admin`, because users cannot create Organizations and the operator creates them without a creator. Set `org:member` as the default role for new members. On `org:member`, enable only _Read members_ (`org:sys_memberships:read`) and _Manage members_ (`org:sys_memberships:manage`). Every Member can then invite and remove Members, and no Member has more authority than another.
6. **Operators**: create one Clerk Organization named "Wisp Operators", invite only Wisp's Operators, and require multi-factor authentication for its Members. Put its `org_…` ID in the service's `OPERATOR_CLERK_ORGANIZATION_ID` and in `VITE_OPERATOR_CLERK_ORGANIZATION_ID`. Never link it to an Organization; the service refuses it.
6. **Paths**: set the home URL and the after-sign-up URL to the Console's origin. The invitation link opens Clerk's Account Portal, which cannot redirect to the Console without these paths.

## Provisioning an Organization

1. The operator creates the Clerk Organization with the Clerk Backend API (`POST /v1/organizations` without `created_by`), then invites its first Member with the role `org:member` (`POST /v1/organizations/{organization_id}/invitations`).
2. The operator calls `POST /v1/operator/organizations` with the Organization's `enrollmentPublicKey` and `clerkOrganizationID`, or links an existing Organization with `PUT /v1/operator/organizations/{organizationID}/clerk-organization`.
3. A token for an unlinked Clerk Organization gets 401.
4. The Organization's backend enrolls with its private key to get its first API key (`packages/service/README.md`, Backend enrollment). The operator and Members never receive a key.

## What a Member can do

- List Assistants, with their model label and last update.
- Create an Assistant with one `POST`, and save a whole document with one `PUT`: name, prompt template (Prompt Variables are derived from its `{{slots}}`), Client Tools (name, description, JSON Schema parameters checked locally, timeout 1–120 seconds), model with price and regions, the four limits, retention (at least 15 minutes), allowed origins and dictation. The next Turn uses the saved document; the last save wins.
- See when the Assistant's model was withdrawn, and the stored replacement model. Saving clears the notice.
- Open an Assistant's Knowledge Base: see each file's name, size, upload time and state (indexing, indexed or indexing failed), never its content or passages. Upload one text (`.txt`), Markdown (`.md`, `.markdown`) or HTML (`.html`, `.htm`) file at a time, of at most 5 MB. The Console refuses other formats, larger files and files that are not UTF-8 text before it sends them, and shows the service's refusals: format, file size, and a full Knowledge Base (50 MB or 1,000 files per Assistant). While a file is indexing, the Console reads the list again 2 seconds after each read, and stops when no file is indexing, the Member leaves the screen, or the service refuses the read with 401, 403 or 404. Other refusals and unknown outcomes are shown, and polling continues. If another Assistant has unsaved changes, Edit Assistant asks before it discards them. A failed file has a delete action and no retry. Deletion asks for confirmation.
- List the API keys, with their name, reach (`All Assistants`, the Assistant names, or `Deleted Assistant`), state, who created each key (`Backend`, or the name of the Member), creation time and last use (`Never` when unused), and revoke an active key after confirmation. **Request key** asks for a key with a name and a reach (every Assistant, or the chosen ones). The service answers 202 with a pending key that has no secret. The Console then shows the command `npx @usewisp/embed-server approve <keyID>`, with **Copy**, and says that the request expires after 24 hours. The holder of the Organization's enrollment key runs this command on their own machine: the secret goes only to that machine. The Console never shows a key's secret. The list shows a pending key as `Pending approval` with its expiry, and **Cancel request** deletes it. An expired request leaves the list. When the Organization already has 20 pending keys, the Console says so (409 `tooManyPendingKeys`). When the answer to a request is lost, the Console reloads the list and asks the Member to check it and cancel a request they do not recognize. The service refuses to revoke the last active key that reaches every Assistant (409 `lastFullAccessKey`); a pending key does not count. The Console tells the Member to get another such key first.
- Read this month's usage once when the screen opens: input, output and total tokens per Assistant (`Deleted Assistant` for Assistants deleted this month, so the rows add up), and the Organization's monthly limit, used tokens and remaining tokens, for the UTC calendar month. Remaining tokens come from the service, which also subtracts the tokens held by running Turns. There is no chart, no cached-token column and no dictation time.

When the channel cannot confirm a result (`requestRejected`, `responseLost`, `streamBroken`), the Console never repeats the request. After an uncertain create it reloads the list; after an uncertain save it reloads the Assistant before it allows another save. Each selected file gets one `fileID` (`PUT` is idempotent for the same `fileID`); after an uncertain upload the Console reads the list: a listed file is uploaded, an absent file can be sent again with the same `fileID` by the Member, and an unreadable list keeps the upload locked until the Member selects Check again. After an uncertain deletion, revocation or cancellation the Console reads the list: an absent item is gone, a present item can be deleted or revoked again. A 404 for the file or key counts as done.

Switching Organization or signing out discards every screen, draft, poll and pending result of the previous Organization and closes its channel. The Console records the Organization of each history entry; a Knowledge Base path of another Organization, after a switch or through Back, is replaced by `/assistants`. A Knowledge Base screen also drops the results of another Assistant.

There is no Assistant deletion, version, change log, playground or Conversation view. Every Member has the role `org:member`.

## Tests

```sh
pnpm --filter @wisp-embed/console test:coverage
pnpm --filter @wisp-embed/service exec vitest run tests/integration/console*.test.tsx tests/integration/members.test.ts
```

Component tests mock Clerk's React module only. The service suites render the Console against the in-process service, PostgreSQL, the real Knowledge Base indexer and locally signed Member tokens. Before a release, check Clerk's real invitation, removal and impersonation flows on a development instance.
