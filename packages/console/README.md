# Wisp Embed Console

A single-page app where Members of an Organization sign in through Clerk, manage membership with Clerk's components, and list, create and configure Assistants. All Members are equal. The Console calls the service's backend API through the encrypted channel, with the Member's Clerk token sealed inside each request.

## Running

```sh
VITE_CLERK_PUBLISHABLE_KEY=pk_… VITE_SERVICE_URL=http://127.0.0.1:8787 pnpm --filter @wisp-embed/console dev
pnpm --filter @wisp-embed/console build
```

| Variable                     | Meaning                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `VITE_CLERK_PUBLISHABLE_KEY` | The Clerk instance's publishable key. The Console holds no Clerk secret key.                                  |
| `VITE_SERVICE_URL`           | The Embed service. Attestation verification is off only when its host is `localhost`, `127.0.0.1` or `[::1]`. |

The service must list the Console's origin in `CONSOLE_ORIGINS` and set `MEMBER_JWT_ISSUER`, `MEMBER_JWKS_URL` and `MEMBER_JWT_AUDIENCE` (see the service README).

## Clerk settings

Use the shared Wisp instance with a dedicated JWT template:

1. **JWT template** named `wisp-embed-console`, signed RS256 by the instance, with a lifetime of at most 5 minutes and these claims:
   ```json
   {
     "aud": "wisp-embed-console",
     "o": { "id": "{{org.id}}" },
     "act": "{{session.actor}}"
   }
   ```
   The audience matches `MEMBER_JWT_AUDIENCE`. `act` is set only during impersonation, and the service refuses any token that carries it.
2. **Allowed origins / authorized parties**: the Console's origin, which must equal an entry of `CONSOLE_ORIGINS`, so that `azp` is accepted.
3. **Sign-up mode: Restricted**. People join only through an Organization invitation.
4. **Organizations**: enabled; personal accounts off; _Allow new members to create organizations_ off and the creation limit at 0. Wisp's operator creates each Clerk Organization.
5. **Roles**: one role, the default for creators and invitees, holding `org:sys_memberships:read`, `org:sys_memberships:manage` and `org:sys_profile:read`. Every Member can then invite and remove Members, and no Member has more authority than another.

## Provisioning an Organization

1. The operator creates the Clerk Organization and invites its first Member in Clerk.
2. The operator calls `POST /v1/operator/organizations` with `clerkOrganizationID`, or links an existing Organization with `PUT /v1/operator/organizations/{organizationID}/clerk-organization`.
3. A token for an unlinked Clerk Organization gets 401.

## What a Member can do

- List Assistants, with their model label and last update.
- Create an Assistant with one `POST`, and save a whole document with one `PUT`: name, prompt template (Prompt Variables are derived from its `{{slots}}`), Client Tools (name, description, JSON Schema parameters checked locally, timeout 1–120 seconds), model with price and regions, the four limits, retention (at least 15 minutes), allowed origins and dictation. The next Turn uses the saved document; the last save wins.
- See when the Assistant's model was withdrawn, and the stored replacement model. Saving clears the notice.

When the channel cannot confirm a result (`requestRejected`, `responseLost`, `streamBroken`), the Console never repeats the request. After an uncertain create it reloads the list; after an uncertain save it reloads the Assistant before it allows another save.

Switching Organization or signing out discards every screen, draft and pending result of the previous Organization and closes its channel.

There is no deletion, role, version, change log, playground or Conversation view.

## Tests

```sh
pnpm --filter @wisp-embed/console test:coverage
pnpm --filter @wisp-embed/service exec vitest run tests/integration/console.test.tsx tests/integration/members.test.ts
```

Component tests mock Clerk's React module only. The service suite renders the Console against the in-process service, PostgreSQL and locally signed Member tokens. Before a release, check Clerk's real invitation, removal and impersonation flows on a development instance.
