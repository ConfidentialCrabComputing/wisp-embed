---
description: "One self-contained file for an AI coding agent: what to ask, the security rules, the full code, the API reference and the final checks."
sidebar_label: "For AI coding agents"
---

# Wisp Embed: integration guide for AI coding agents

This file is written for an AI coding agent that integrates Wisp Embed into an Organization's product. It is self-contained: an agent can follow it without reading anything else. Humans can read it too; they start at the [quick start](quick-start.md). Each topic also has its own page, listed in [`/llms.txt`](https://docs.embed.usewisp.io/llms.txt); the security pages are [integration-requirements.md](integration-requirements.md) and [guarantee.md](guarantee.md).

**Agent: read this whole file before writing code.** The rules in [Hard rules](#hard-rules) are security requirements that the service does not check. Breaking one does not fail any test; it silently removes the privacy guarantee the Organization is paying for. When this file and your habits disagree, follow this file.

## What you are building

Wisp Embed gives the Organization's web product an AI assistant that works by calling functions of the page (Client Tools). Wisp runs the model and gets no access to the Organization's systems: the model only asks, and the page runs each function in the user's own session. The interface is the Organization's own: usually a chat panel, but it can be a command bar, a button, or no chat at all. Conversations are processed in attested TEEs and stored encrypted; the browser SDK verifies the service's attestation before sending anything.

Three parts, and only these three:

1. **Backend (the Organization's server).** Holds the API key that the human got when they created the Organization. Configures Assistants, and mints a short-lived Session Token for the signed-in user on request. Uses `@usewisp/embed-server`.
2. **Frontend (the Organization's React app).** Shows the panel, asks the backend for Session Tokens, runs Client Tools in the user's browser session. Uses `@usewisp/embed-react`.
3. **Assistant configuration.** A JSON document per Assistant (prompt, model, tools, limits, retention, origins), saved through the backend's encrypted API client or in the Console. One Assistant for staging, one for production.

A static site with no backend has no backend part: its page gets Session Tokens from the service with a Browser Key. See [Choose the access mode](#choose-the-access-mode).

Terms: an **Organization** is the company that embeds Wisp Embed in its product; a **Member** is a person of its team who uses the Console (`https://embed.usewisp.io`); an **End User** is a person who talks to an Assistant, known only by an opaque ID: the one the backend gives for a person signed in to the Organization's product, or, without a backend, one the service derives from the Browser Key; an **Assistant** is one configured assistant; a **Conversation** is one exchange of messages between one End User and one Assistant; a **Turn** is one request to the model; a **Client Tool** is a function the model can ask the browser to run; a **Prompt Variable** is a per-End-User value filled into the prompt template; a **Knowledge Base** is an Assistant's documents; a **Contextual Update** is text about what the End User is doing on the page; a **Browser Key** is a key pair that the SDK keeps in the browser, which proves that a request comes from the browser profile that holds it.

## Ask the human first

Stop and ask for anything below that the project does not already answer. Do not invent values.

| You need | Why | Where it comes from |
|---|---|---|
| The API key, in the secret store | Every backend call needs it | The human creates the Organization (step 1) and puts the API key in the secret store. It works once Wisp approves the Organization |
| Where secrets are stored | The API key and the enrollment private key must never be in code, the repo or the browser | The API key: the project's secret store (environment, vault, KMS). The enrollment private key: only with the human who created the Organization, on their trusted machine, never the secret store |
| Whether the product has a backend that signs End Users in, and whether a history must open only in the browser that created it | It sets the access mode of each Assistant, which cannot change later | The human. See [Choose the access mode](#choose-the-access-mode) |
| How the backend knows the signed-in user | The End User ID must come from the backend's own session | The project's existing auth |
| Which user fields the assistant may know | They become Prompt Variables, and the End User can read them | The human; keep it minimal |
| The exact origins of staging and production | Requests from other origins are refused | The deployment, e.g. `https://app.example.com` |
| Which actions the assistant may take, and which ones change something | Each becomes a Client Tool; each side-effecting one needs a confirmation card | The human |
| Retention in minutes (at least 15) | How long a Conversation is kept after its last message | The human |
| Whether dictation is wanted | It needs the microphone and a `dictation: true` Assistant | The human |
| Which documents the assistant should answer from | They go into the Knowledge Base, and End Users can get their content through the model | The human; text, Markdown or HTML files |
| Whether users attach images | It needs a model that reads images, and limits on the Assistant | The human |
| Whether users attach documents to messages | Their text goes to the model with the message; limits on the Assistant | The human |
| Which interface is wanted | The packages ship no interface | The human: a chat panel, a command bar, a button |

## Choose the access mode

Each Assistant has an access mode, set when it is created. It cannot change later: a replace with another `access` gets 409 `accessModeImmutable`.

| `access` | Use it for | Session Token | Who opens a Conversation |
|---|---|---|---|
| `endUser` (default) | A product whose backend signs End Users in | Your backend mints it | The End User, on any device |
| `browserKey` | The same, when a history must open only in the browser that created it | Your backend mints it, and the client also proves its Browser Key | The End User, in the browser whose Browser Key created it |
| `noBackend` | A static site, such as a dapp | The page gets it from the public route of the service, with its Browser Key | The browser profile that holds the Browser Key |

- The Browser Key modes need the packages at 0.5.0 or later. An older SDK on a `browserKey` Assistant gets 401 `browserKeyRequired`.
- A Browser Key proves control of a key that the browser keeps. It does not authenticate a person, a device or a wallet. Every script of the page's origin can use the stored key and read its history.
- Cleared site data, another browser or another profile starts an empty history. The old history stays on the service until Retention, a deletion or an erasure removes it.

**For `browserKey`**, generate the backend of the `endUser` mode without change: `mintSessionToken` is the same call. In the frontend, add `browserKey` to the provider. Erasure by End User ID covers the Conversations of every Browser Key of the End User. See [session-tokens.md](session-tokens.md#one-history-per-browser).

**For `noBackend`**, generate no backend code, no Session Token endpoint and no `getSessionToken`:

- **Which parts of this guide apply.** Skip Step 4, the backend code and every route that needs the API key. In Step 3 the human creates the Assistant with the command below. In Step 5, use the panel of [Access modes in the frontend](#access-modes-in-the-frontend) instead of a provider with `getSessionToken`. Hard rules 2 and 4, and the `endUserKey={endUserID}` or `key={endUserID}` part of rule 11, apply only with a backend: the page has no session, so it sets no End User ID and no Prompt Variable, and a Client Tool handler reads public data or calls an API that checks permissions itself. The page keeps the Assistant ID and the service URL in its own public config, not in a backend. Every other hard rule applies. In the done-checks, the lines about the Session Token endpoint, the API key in the secret store, `endUserKey={endUserID}` or `key={endUserID}`, Client Tool handlers that call the Organization's API with the End User's credentials, and account deletion apply only with a backend.
- **Agent:** do not create the Assistant yourself. Give the human the command: `npx @usewisp/embed-server@<version> create-assistant --file <document.json> --access noBackend --api-key-file <file>`. The Assistant starts with `publicAccess` off. The human turns it on with `restore-assistant <assistantID>`, which refuses `--yes`, and turns it off again with `suspend-assistant <assistantID>`. The Console has the same choice and the same switch.
- The document needs at least one allowed origin, `limits.tokensPerDay`, `limits.tokensPerMonth` and `limits.concurrentTurns`, and no Prompt Variables. Images or documents also need `limits.attachmentBytesPerDay`, documents need `limits.concurrentDocumentReads`, and dictation needs `limits.dictationSecondsPerDay`. Images and documents default to 5 per message: for text only, set `imagesPerMessage` and `documentsPerMessage` to 0.
- These caps are the cost boundary, and every visitor shares them: one visitor can use the budget of the whole day. The per-End-User limits apply to each Browser Key, and a new key resets them.
- `allowedOrigins` is not authentication. A caller outside a browser can leave out or forge the `Origin` header.
- Any visitor can make the model repeat the prompt and the Knowledge Base passages: put nothing there that a visitor may not read. A Client Tool handler runs in the visitor's page: read public data only, or call an API that checks permissions itself.
- In the frontend, render the provider without `getSessionToken`. For one history per wallet, give `browserKeyScope` and render no provider while no wallet is connected. Use `onBrowserKeyStorageUnavailable` to tell the visitor that this visit's Conversations may not come back after a reload. See [Access modes in the frontend](#access-modes-in-the-frontend).

[static-sites.md](static-sites.md) has the full page: [the Browser Key](static-sites.md#the-browser-key), [shared budgets](static-sites.md#shared-budgets), [suspend public access](static-sites.md#suspend-public-access) and [what allowed origins do not stop](static-sites.md#what-allowed-origins-do-not-stop).

## Hard rules

Each rule is a requirement for the guarantee. None is enforced by the service.

1. **MUST NOT** put the API key (`wek_…`) or the enrollment private key in frontend code, a bundle, a public environment variable (`NEXT_PUBLIC_*`, `VITE_*`, `REACT_APP_*`), logs or the repository.
2. **MUST** derive `endUserID`, the `usageGroupID` if you use one, and every Prompt Variable on the backend from the authenticated session. **MUST NOT** read them from the request body, query string, headers or anything else the browser sends. The service trusts whatever End User ID the backend names; taking it from the browser lets any user read anyone's history.
3. **MUST** show the End User a confirmation card before any Client Tool with a side effect (create, update, delete, send, pay, invite, share) runs. The card shows the call's actual arguments, not a summary written by the model. If the user declines, throw `ToolDeclined` and do nothing.
4. **MUST** call the Organization's own API from Client Tool handlers as the signed-in user, so that API checks permissions on every call exactly as it does for the normal UI. **MUST NOT** treat the tool list, the prompt or the model as a permission check.
5. **MUST NOT** put secrets, internal URLs, other users' data or confidential rules in the prompt template or Prompt Variables. Assume every End User can make the model repeat its whole prompt.
6. **MUST** return from a Client Tool only what the model needs. Fields the user may not see, other users' data and secrets stay out of tool results.
7. **MUST** render assistant replies as plain text, or as Markdown **without raw HTML and without loading images or any other resource from outside the Organization's origins**. Links stay links the user clicks. Never use `dangerouslySetInnerHTML` on reply text.
8. **MUST NOT** send the arguments of a read-only Client Tool (search, lookup, preview) to any third party (external search, analytics, logging SaaS). Send them only to the Organization's own API.
9. **MUST** keep only trusted scripts on the pages that host the panel. Any script there (tag managers, analytics, chat widgets) runs as the End User and can read the Session Token and the Conversations. With a Browser Key, any script of the origin can use the stored key at any later time and read the Conversations of earlier visits too.
10. **MUST NOT** set `verification="off"` outside local development. The SDK accepts it only on `localhost`, `127.0.0.1` or `[::1]`; production code must not pass it at all.
11. **MUST** give the provider the signed-in End User (`endUserKey={endUserID}` from 0.5.0, or `key={endUserID}`), so it mounts again when the End User changes and nothing carries over between End Users. **SHOULD** throw a `SessionTokenSourceError` from `getSessionToken` when the backend has nobody, or another End User, signed in: see [Follow the signed-in End User](react.md#follow-the-signed-in-end-user). With a backend, **MUST** render no provider until the token source is ready: a provider without `getSessionToken` uses a Browser Key, even for one render.
12. **MUST NOT** tell End Users that voice features served by another provider (a voice call, a speech API) have these guarantees. Only dictation through `useDictation` does.

## Step 1. Create the Organization (the human, once)

The human creates the Organization once, in one of two ways. **Agent:** do neither yourself, and do not read the key files or the API key. The human does it in their own browser or terminal, so no private key or API key appears in your transcript.

**In the Console**, the simplest way: the human signs up at `https://embed.usewisp.io` and selects **Create an Organization**. They download `enrollment-key.pem` and `recovery-key.pem` before anything is sent, and copy the API key, which is shown once, to the secret store. The Console links itself to the new Organization. Wisp serves that page; the command below is for those who do not want their keys made in a served page.

**With the command**, on a trusted machine. Replace `<version>` with the exact version of `@usewisp/embed-server` in the project's lockfile.

```sh
npx @usewisp/embed-server@<version> init --name "<Organization name>"
```

- Before it sends anything, the command prints the recovery private key once and asks the human to confirm that they stored it offline (or writes it to the file in `--recovery-out`). It then writes `enrollment-key.pem`, `recovery-key.pub` (the public key only) and a temporary file with the first API key's secret to `.wisp-embed`, each with mode 0600.
- It sends a request signed by the enrollment key through the attested channel, with no credential. The secret travels sealed to the service's TEE. The service creates the Organization "pending approval", binds both public keys, and stores the first full-access API key as a verifier only.
- The command writes `organization.json` (`{"organizationID", "serviceURL"}`) and `api-key` (`wek_…`), removes the temporary secret file, and stops. It does not wait for Wisp.
- If the answer is lost, the human runs the same command again in the same folder: it sends the same values and gets the same IDs. Other refusals: 409 `enrollmentKeyInUse`, 429 `tooManyOrganizationRequests`, 409 `requestReplayed`.
- Wisp reviews the request, sets the token limit, and approves or rejects. A request that Wisp does not approve within 30 days is deleted. Until the approval, the API key and the Members get 403 `organizationPendingApproval`; after it, the key works with no action.
- The human copies `.wisp-embed/api-key` to the secret store, keeps the recovery private key offline, and keeps `enrollment-key.pem` on the trusted machine. Add `.wisp-embed` to `.gitignore`.

The other `embed-server` commands read `.wisp-embed/enrollment-key.pem` and `.wisp-embed/organization.json`; `--private-key <file>` and `--organization <ID>` replace these files.

In both ways, the human then waits for Wisp's approval. An Organization made with the command must also be linked to the Console before it can run a Turn or a dictation: until then, both answer 403 `organizationNotLinked`. See [Link the Console and approve Members](#link-the-console-and-approve-members).

## Step 2. Enroll a new key after a rotation (trusted machine)

`init` gives the first API key. `enrollBackend` gets a new full-access API key, signed by the enrollment private key, through the attested channel, and hands it to `save` at once. The human runs it on the trusted machine that holds `enrollment-key.pem`, not in the deployed backend; `save` puts the new API key in the secret store. Use it after a rotation (below). `checkOnlyKey` then proves that every other API key of this Organization names a Member who requested it. Run it only when the Organization holds no other key of the backend: after `rotate --revoke-all`, or after the first enrollment of an Organization that Wisp created before `init`. It returns the keys Members requested in the Console, pending or active, with their `createdByMember`: show them to the human and ask whether their team requested them. An active key that their team did not approve means someone else held the enrollment key: stop and tell the human that the Organization must not be used. Use the key only after the check passes. If the check fails on a network error, run it again with the saved key; do not enroll again. If it throws the "never received" error, stop and tell the human: the Organization must not be used.

If `enroll` throws `EnrollmentFailed` after sending (the answer was lost), keep `error.requestID`, enroll again, and pass the lost request IDs to `checkOnlyKey`.

### Set a recovery key on an older Organization

`init` sets the recovery key. An Organization that Wisp created before `init` has none: ask the human to set it right after its first enrollment. **Agent:** do not run this command yourself. The human runs it in their own terminal, so the recovery private key never appears in your transcript.

```sh
npx @usewisp/embed-server@<version> recovery-key
```

- The command prints the recovery private key once and asks the human to confirm that they stored it offline, before the service stores the public key. With `--out <file>`, it writes the key to that new 0600 file instead. The human keeps it away from the enrollment key.
- The enrollment key can set a recovery key only when none is set. Only the recovery key replaces a recovery key that is set.
- If the command fails with `recoveryKeyLocked` right after the first enrollment, someone else set a recovery key on this Organization. Stop and tell the human: the Organization must not be used.

### If a credential leaks

`rotate` makes a new enrollment key pair, and writes its private key over `enrollment-key.pem` only after the service accepted it. With `--revoke-all`, the same step revokes every API key of the Organization, pending keys included. A full-access API key cannot replace the enrollment key. Tell the human which command to run:

- Leaked API key: `npx @usewisp/embed-server@<version> rotate --revoke-all`. Then the human enrolls again on the trusted machine with the new private key (step 2), runs `checkOnlyKey`, and creates again the restricted keys it needs.
- Leaked or lost enrollment private key: `npx @usewisp/embed-server@<version> rotate --recovery-private-key <file> --revoke-all`, with the recovery private key in `<file>`. Then the human enrolls again as above, and the human runs `link-console` again with the new key: the rotation does not remove the Members or the Console link that a thief may have approved. It removes every passkey. `link-console` replaces the link and removes every approved Member except the one it names; the human then approves the other Members again.
- Lost enrollment key and lost recovery key: stop and tell the human; they create a new Organization with `init` in a new folder.
- A Session Token minted with a leaked key before the rotation still works for up to 15 minutes.

## Step 3. Configure the Assistants (backend)

Create two Assistants with the same document except `name` and `allowedOrigins`, one for staging and one for production. Store both `assistantID`s in the backend's configuration. To change an Assistant later, change staging first, test, then apply the same change to production with `replaceAssistant`. There are no versions: keep the documents in the repository.

A Member can also create and edit Assistants in the Console (**Assistants**, **New Assistant**). The Console's editor shows an Assistant's ID with **Copy**; your backend reads it with `GET /v1/assistants`. For local development, add the local origin, such as `http://localhost:3000`, to the staging Assistant's `allowedOrigins`.

## Step 4. Session Token endpoint (backend)

Add `POST /api/wisp/session-token` (any path works) behind the project's existing authentication. It mints a token for the signed-in user and returns the **whole** minted object as JSON. Keep one `ServerClient` per process.

## Link the Console and approve Members

Members use the Console at `https://embed.usewisp.io` with the human's own Clerk Organization. Wisp cannot link a Clerk Organization or add a Member: only the enrollment key, or a passkey that it registered, does. Give the human these commands; they run them on the trusted machine.

1. The human signs in to the Console, creates a Clerk Organization, and copies the Clerk Organization ID and Clerk user ID that the last step of **Link it** shows, on the **Set up Wisp** screen.
2. `npx @usewisp/embed-server@<version> link-console <clerkOrganizationID> --member <clerkUserID>` links the Clerk Organization and approves that user as the first Member. It replaces any former link and its approved Members.
3. Each later Member joins the Clerk Organization and gets 403 `memberPendingApproval` until the human runs `npx @usewisp/embed-server@<version> approve-member <clerkUserID>`. `remove-member <clerkUserID>` removes a Member. In the Console, the human can sign these approvals with a passkey of the Organization; `passkeys` lists the passkeys and `remove-passkey <credentialID>` removes one.

- The service accepts a Member only when Clerk lists them in the linked Clerk Organization **and** the enrollment key or one of its passkeys approved them. Without a link, the Console's tokens get 403 `clerkOrganizationNotLinked`.
- Each command shows the IDs and asks for confirmation. The human approves only a user ID that a person they know sent.
- The Console has the same steps in the browser (**Link it** on the setup screen, and **Approve or remove Members in the browser** on the Members page). They read the enrollment key file in the browser, or use a passkey, and never store or send the private key.

## Approve a key a Member requested

Members can request API keys in the Console. A requested key is pending: it has no secret, authenticates nothing and expires after 24 hours. Only the holder of the enrollment private key, or of one of its passkeys in the Console, activates it. On their own machine, the holder runs:

```sh
npx @usewisp/embed-server@<version> approve <keyID> --out <file>
```

- The command reads the pending key from the service through the attested channel, not from the Console. It shows the key ID, the name, the reach, the requester (a Clerk user ID) and the dates, and asks for confirmation.
- **Check the requester.** The human approves only a key that a person they know requested.
- On approval, the command signs the key ID, the decision, and the name and reach as shown. The service creates the secret only then, and returns it sealed to that machine: in a new file with mode 0600 with `--out`, or printed without it. Wisp and the Console never see it.
- If the key changed after the command read it, the service answers 409 `pendingKeyChanged` and changes nothing. Run the command again.
- `npx @usewisp/embed-server@<version> reject <keyID>` deletes the pending key.

**Agent:** never approve a key for the human. Give them the command. `approve`, `link-console` and `approve-member` refuse `--yes`, and every confirmation needs a terminal.

## Backend code

Adapt names, keep the logic. This is the type-checked file `packages/server/examples/quickStartBackend.ts`:

```ts
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { enroll } from "@usewisp/embed-server/enrollment";
import { createServerClient } from "@usewisp/embed-server/serverClient";
import type { ServerClient } from "@usewisp/embed-server/serverClient";

export const serviceURL = "https://api.embed.usewisp.io";

export interface ReceivedKey {
  keyID: string;
  key: string;
  requestID: string;
}

interface ListedKey {
  keyID: string;
  name: string;
  createdByMember?: string | null;
}

async function expectStatus(answer: Response | { failure: string }, status: number, action: string): Promise<Response> {
  if (!(answer instanceof Response)) {
    throw new Error(`${action} failed: ${answer.failure}`);
  }
  if (answer.status !== status) {
    await answer.body?.cancel();
    throw new Error(`${action} failed with HTTP ${answer.status}`);
  }
  return answer;
}

async function revokeLostKeys(server: ServerClient, apiKeys: ListedKey[], lostRequestIDs: string[]): Promise<ListedKey[]> {
  const lost = apiKeys.filter((apiKey) => lostRequestIDs.some((requestID) => apiKey.name.endsWith(requestID.slice(0, 16))));
  for (const apiKey of lost) {
    await expectStatus(await server.request({ method: "DELETE", path: `/v1/api-keys/${apiKey.keyID}` }), 204, "Revoking a lost key");
  }
  return apiKeys.filter((apiKey) => !lost.includes(apiKey));
}

export async function enrollBackend(organizationID: string, privateKey: string, save: (received: ReceivedKey) => Promise<void>): Promise<ReceivedKey> {
  const enrolled = await enroll({ serviceURL, organizationID, privateKey, name: "acme-backend" });
  const received = { keyID: enrolled.apiKey.keyID, key: enrolled.apiKey.key, requestID: enrolled.requestID };
  await save(received);
  return received;
}

export async function checkOnlyKey(received: ReceivedKey, lostRequestIDs: string[] = []): Promise<ListedKey[]> {
  const server = createServerClient({ serviceURL, apiKey: received.key });
  try {
    const answer = await expectStatus(await server.request({ method: "GET", path: "/v1/api-keys" }), 200, "Listing the API keys");
    const { apiKeys } = (await answer.json()) as { apiKeys: ListedKey[] };
    const remaining = await revokeLostKeys(server, apiKeys, lostRequestIDs);
    const others = remaining.filter((apiKey) => apiKey.keyID !== received.keyID);
    if (others.some((apiKey) => typeof apiKey.createdByMember !== "string")) {
      throw new Error("The Organization holds a key this backend never received. Do not use it; ask for a new Organization.");
    }
    return others;
  } finally {
    server.close();
  }
}

export function helpAssistant(name: string, origin: string) {
  return {
    name,
    prompt: { template: "You help {{firstName}} use the Acme project tracker. Decline anything unrelated to it.", variables: ["firstName"] },
    model: "deepseek-v4-1-flash",
    limits: { tokensPerEndUserPerDay: 100000, concurrentTurnsPerEndUser: 1 },
    retentionMinutes: 60,
    allowedOrigins: [origin],
    dictation: true,
    clientTools: [
      {
        name: "createTask",
        description: "Creates a task in one project. The End User confirms it first.",
        parameters: {
          type: "object",
          properties: { projectID: { type: "string" }, title: { type: "string", minLength: 1, maxLength: 200 } },
          required: ["projectID", "title"],
          additionalProperties: false,
        },
        timeoutSeconds: 120,
      },
    ],
  };
}

export type AssistantDocument = ReturnType<typeof helpAssistant>;

export async function createAssistant(server: ServerClient, document: AssistantDocument): Promise<string> {
  const answer = await expectStatus(await server.request({ method: "POST", path: "/v1/assistants", body: document }), 201, "Creating the Assistant");
  const { assistantID } = (await answer.json()) as { assistantID: string };
  return assistantID;
}

export async function replaceAssistant(server: ServerClient, assistantID: string, document: AssistantDocument): Promise<void> {
  const answer = await expectStatus(await server.request({ method: "PUT", path: `/v1/assistants/${assistantID}`, body: document }), 200, "Saving the Assistant");
  await answer.body?.cancel();
}

export async function setUpAssistants(apiKey: string): Promise<{ staging: string; production: string }> {
  const server = createServerClient({ serviceURL, apiKey });
  try {
    const staging = await createAssistant(server, helpAssistant("help-staging", "https://staging.acme.example"));
    const production = await createAssistant(server, helpAssistant("help-production", "https://app.acme.example"));
    return { staging, production };
  } finally {
    server.close();
  }
}

export interface SignedInUser {
  userID: string;
  firstName: string;
}

export async function sessionTokenFor(server: ServerClient, assistantID: string, user: SignedInUser): Promise<SessionToken> {
  return server.mintSessionToken({ assistantID, endUserID: user.userID, promptVariables: { firstName: user.firstName } });
}

export async function answerSessionTokenRequest(server: ServerClient, assistantID: string, user: SignedInUser | undefined): Promise<Response> {
  if (!user) {
    return new Response(null, { status: 401 });
  }
  const token = await sessionTokenFor(server, assistantID, user);
  return new Response(JSON.stringify(token), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
```

## Step 5. The panel (frontend)

Wrap the panel in `ConversationProvider` with `key={endUserID}`, or `endUserKey={endUserID}` from 0.5.0. `getSessionToken` calls the backend endpoint and returns the parsed `SessionToken` object, not a string. Implement `confirmTask` as the project's own confirmation card and `createTask` as a call to the project's own API. `confirmTask` shows nothing and rejects when `signal` is already aborted, adds its `abort` listener with `{ once: true }` before it shows the card, closes the card and rejects when `signal` aborts, and removes the listener once the End User answers.

This is the type-checked file `packages/react/examples/quickStartPanel.tsx`:

```tsx
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { sessionTokenSchema } from "@usewisp/embed-protocol/sessionToken";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { ToolDeclined } from "@usewisp/embed-sdk/toolRound";
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";
import { useConversation } from "@usewisp/embed-react/useConversation";
import { useConversationClientTool } from "@usewisp/embed-react/useConversationClientTool";
import { useDictation } from "@usewisp/embed-react/useDictation";

const serviceURL = "https://api.embed.usewisp.io";

export interface TaskDraft {
  projectID: string;
  title: string;
}

export interface PanelProps {
  endUserID: string;
  assistantID: string;
  confirmTask: (draft: TaskDraft, signal: AbortSignal) => Promise<boolean>;
  createTask: (draft: TaskDraft, signal: AbortSignal) => Promise<{ taskID: string }>;
}

async function getSessionToken(): Promise<SessionToken> {
  const response = await fetch("/api/wisp/session-token", { method: "POST", credentials: "same-origin" });
  if (!response.ok) {
    throw new Error(`Session Token request failed with HTTP ${response.status}`);
  }
  return sessionTokenSchema.parse(await response.json());
}

function waitingUntil(retryAt: string | undefined): boolean {
  return retryAt !== undefined && Date.parse(retryAt) > Date.now();
}

function taskDraftOf(args: Record<string, unknown>): TaskDraft {
  return { projectID: String(args.projectID), title: String(args.title) };
}

export function HelpPanel(props: PanelProps) {
  return (
    <ConversationProvider key={props.endUserID} serviceURL={serviceURL} assistantID={props.assistantID} getSessionToken={getSessionToken}>
      <Chat confirmTask={props.confirmTask} createTask={props.createTask} />
    </ConversationProvider>
  );
}

function Chat(props: Pick<PanelProps, "confirmTask" | "createTask">) {
  const { status, retryAt, messages, reply, isReplying, startSession, sendUserMessage, getID } = useConversation();
  const dictation = useDictation();
  const [draft, setDraft] = useState("");

  useConversationClientTool("createTask", async (args, { signal }) => {
    const task = taskDraftOf(args);
    const accepted = await props.confirmTask(task, signal);
    signal.throwIfAborted();
    if (!accepted) {
      throw new ToolDeclined();
    }
    return props.createTask(task, signal);
  });

  const [, setClock] = useState(0);
  useEffect(() => {
    const delayMs = Date.parse(retryAt ?? "") - Date.now();
    if (!(delayMs > 0)) {
      return;
    }
    const timer = setTimeout(() => setClock(Date.now()), delayMs);
    return () => clearTimeout(timer);
  }, [retryAt]);

  useEffect(() => {
    if (dictation.text) {
      setDraft(dictation.text);
    }
  }, [dictation.text]);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!getID()) {
      startSession();
    }
    const text = draft;
    setDraft("");
    await sendUserMessage(text);
  };

  const dictate = async () => {
    if (dictation.status === "recording") {
      dictation.stop();
      return;
    }
    await dictation.start();
  };

  if (status === "attestation_failed") {
    return <p>The assistant could not verify its server and stopped. Reload the page to try again.</p>;
  }
  return (
    <section>
      {messages.map((message) => (
        <p key={message.key}>{message.text}</p>
      ))}
      {isReplying && <p>{reply}</p>}
      <form onSubmit={send}>
        <textarea value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button type="button" onClick={dictate}>
          Dictate
        </button>
        <button type="submit" disabled={isReplying || draft.length === 0 || waitingUntil(retryAt)}>
          Send
        </button>
      </form>
    </section>
  );
}
```

## More features

Add only what the human asked for. The snippets are from the type-checked files `packages/server/examples/guideBackend.ts` and `packages/react/examples/guidePanels.tsx`.

### A helper for backend calls

```ts
export async function call<Answer>(server: ServerClient, request: ServerRequest, ...statuses: number[]): Promise<Answer> {
  const answer = await server.request(request);
  if (!(answer instanceof Response)) {
    throw new Error(`${request.method} ${request.path} failed: ${answer.failure}`);
  }
  if (!statuses.includes(answer.status)) {
    const refusal = (await answer.json().catch(() => ({}))) as { error?: string };
    throw new Error(`${request.method} ${request.path} failed with HTTP ${answer.status} ${refusal.error ?? ""}`);
  }
  if (answer.status === 204) {
    return undefined as Answer;
  }
  return (await answer.json()) as Answer;
}
```

### Knowledge Base

Each Assistant has its own Knowledge Base: text, Markdown or HTML files of at most 5 MB, at most 1,000 files and 50 MB per Assistant. For each message the model gets the passages that fit, at most 10, or none when nothing fits well enough. Upload to the staging and the production Assistant both. A Member can upload in the Console too.

```ts
export async function uploadKnowledgeFile(server: ServerClient, assistantID: string, name: string, content: string): Promise<KnowledgeFile> {
  const fileID = crypto.randomUUID();
  const body = { name, mediaType: "text/markdown", content };
  return call<KnowledgeFile>(server, { method: "PUT", path: `/v1/assistants/${assistantID}/knowledge-base/files/${fileID}`, body }, 202, 200);
}
```

- `mediaType` is `text/plain`, `text/markdown` or `text/html`. The file starts in state `indexing` and becomes `indexed` or `failed`; list them with `GET /v1/assistants/{assistantID}/knowledge-base`.
- The same `fileID` sent again changes nothing, so a failed request can be sent again. A file with the same name is a second file: delete the old one first.
- Upload nothing that End Users may not read.

### Page context

A Contextual Update tells the model what the End User has open. The model reads it as data and does not answer it. It needs an open session and is at most 4 KB.

```tsx
export function usePageContext(text: string | undefined): void {
  const { conversationID, sendContextualUpdate } = useConversation();
  useEffect(() => {
    if (!conversationID || !text) {
      return;
    }
    sendContextualUpdate(text).catch((error: unknown) => console.warn("The Contextual Update was not sent", error));
  }, [conversationID, text, sendContextualUpdate]);
}
```

### Images

`sendUserMessage(text, { images })` takes `File` or `Blob` objects: JPEG, PNG or WEBP, within the Assistant's `imageBytes` and `imagesPerMessage`, on a model that reads images. `useConversation().capabilities.images` gives the page these values. A refused message throws `InvalidMessage` (from `@usewisp/embed-sdk/messageImages`) with a `reason`: `imagesNotReadable`, `tooManyImages`, `imageTypeNotAllowed`, `imageTooLarge`, `imageTypeMismatch`, `imageTruncated`, `imageMalformed` or `textTooLong`. A stored image is read with `readImage(sequence, position)`, which gives a `Blob`.

### Documents

A document (PDF, `.docx`, `.xlsx`, `.pptx` or plain text) is uploaded before its message. `prepareDocument(file, name)` checks it against `useConversation().capabilities.documents` (`mediaTypes`, `maxDocumentBytes`, `maxDocumentsPerMessage`), uploads it and resolves with a `PreparedDocument`; its `description.readable` is `false` when the service could not read any text, and the page shows that before the user sends. `removeDocument(document)` deletes one that the user takes off the message. `sendUserMessage(text, { documents })` sends the prepared documents, at most the Assistant's `documentsPerMessage`. A refused file throws `InvalidDocument` (from `@usewisp/embed-sdk/messageDocuments`) with a `reason`: `documentsNotAccepted`, `documentTooLarge`, `documentNameNotAllowed`, `unsupportedDocument`, `legacyOffice`, `protectedOffice`, `tooManyDocuments` (the Conversation already holds `maxDocumentsPerMessage` documents not sent or removed) or `documentOfAnotherConversation`. A document is sent once: prepare the file again for another message. The SDK uploads again by itself a document that expired after 15 minutes. The model reads the text only; there is no route that gives a document back. See [documents.md](documents.md).

### History

`listConversations({ cursor? })` gives pages of 20 Conversations with `conversationID`, `title`, `createdAt` and `lastMessageAt`. `startSession({ conversationID })` reopens one, and `deleteConversation(id)` deletes one. `resumeLatestConversation()` reopens the latest one in one step and resolves `"resumed"` or `"empty"`; `isInitializing` is `true` until then, and a `sendUserMessage()` made meanwhile waits for it. See [conversations.md](conversations.md#reopen-the-latest-conversation).

### Messages and Client Tool cards

Each item of `messages` has a stable `key` and a `role`: `"user"` (`text`, `images`, `documents`), `"assistant"` (`text`, and `failure` when the Turn failed) or `"tools"` (`calls`, each with `name`, `arguments` and, once it ended, `outcome.status`: `ok`, `error`, `declined`, `cancelled`, `timed_out` or `interrupted`). While an answer streams, show `reply` after the messages.

### Usage and erasure

```ts
export async function readUsage(server: ServerClient): Promise<Usage> {
  return call<Usage>(server, { method: "GET", path: "/v1/usage" }, 200);
}

export async function eraseEndUser(server: ServerClient, assistantIDs: string[], endUserID: string): Promise<number> {
  let deleted = 0;
  for (const assistantID of assistantIDs) {
    const path = `/v1/assistants/${assistantID}/end-user-conversations/delete`;
    const { deletedCount } = await call<{ deletedCount: number }>(server, { method: "POST", path, body: { endUserID } }, 200);
    deleted += deletedCount;
  }
  return deleted;
}
```

A send that meets a limit resolves `{ status: "limit", scope, retryAt }`, with `scope` being `endUserDay`, `organizationMonth`, `usageGroupMonth`, `concurrentTurns`, or one of the Assistant's own caps: `assistantDay`, `assistantMonth` or `assistantConcurrentTurns`.

### Access modes in the frontend

With a backend, render no provider while the authentication loads. Otherwise the provider of that render uses a Browser Key, and the service refuses its mint with 409 `sessionTokenRequired`. For a `browserKey` Assistant, add the `browserKey` prop to this provider:

```tsx
type Auth = { ready: false } | { ready: true; endUserID: string; fetchToken: () => Promise<SessionToken> };

export function SignedInPanel({ auth, assistantID }: { auth: Auth; assistantID: string }) {
  if (!auth.ready) {
    return <p>Loading the assistant…</p>;
  }
  return (
    <ConversationProvider key={auth.endUserID} serviceURL={serviceURL} assistantID={assistantID} getSessionToken={auth.fetchToken}>
      <Chat />
    </ConversationProvider>
  );
}
```

Without a backend, a dapp gives each wallet its own history with `browserKeyScope`, and renders no provider while no wallet is connected. A new scope mounts the children again by itself. The scope does not prove that the visitor owns the wallet: anyone with the same browser profile can select any address.

```tsx
export function WalletPanel({ assistantID, wallet }: { assistantID: string; wallet: { chainID: number; address: string } | undefined }) {
  const [lostScope, setLostScope] = useState<string>();
  if (!wallet) {
    return <p>Connect a wallet to see its Conversations.</p>;
  }
  const scope = `eip155:${wallet.chainID}:${wallet.address.toLowerCase()}`;
  return (
    <ConversationProvider serviceURL={serviceURL} assistantID={assistantID} browserKeyScope={scope} onBrowserKeyStorageUnavailable={() => setLostScope(scope)}>
      {lostScope === scope && <p>This browser does not keep your Conversations now. They may not come back after a reload.</p>}
      <Chat />
    </ConversationProvider>
  );
}
```

Never pass an empty scope, such as `browserKeyScope={address ?? ""}`: the provider throws from its effect. [react.md](react.md#what-a-prop-change-does) says which prop changes start another End User.

## Reference

### Packages and imports

The packages are on npm: the backend installs `@usewisp/embed-server` and `@usewisp/embed-protocol`, the frontend `@usewisp/embed-react`, `@usewisp/embed-sdk` and `@usewisp/embed-protocol`. Use only these import paths; there is no root import and no barrel file.

| Import | What |
|---|---|
| `@usewisp/embed-server/enrollment` | `generateEnrollmentKeyPair()`, `enroll({ serviceURL, organizationID, privateKey, name? })`, `EnrollmentFailed` |
| `@usewisp/embed-server/serverClient` | `createServerClient({ serviceURL, apiKey })` → `{ mintSessionToken({ assistantID, endUserID, usageGroupID?, promptVariables? }), request({ method, path, body? }), close() }`; `MintFailed` |
| `@usewisp/embed-react/conversationProvider` | `ConversationProvider` props: `serviceURL`, `assistantID`, `getSessionToken?` (left out only for `noBackend`), `browserKey?` (`true`, with `getSessionToken`, for `browserKey`), `browserKeyScope?`, `browserKeyStore?`, `onBrowserKeyStorageUnavailable?`, `fetch?`, `verification?`, `onMessage?`, `onStatusChange?`, `onError?` |
| `@usewisp/embed-react/useConversation` | `status`, `message`, `retryAt`, `limitScope`, `messages`, `reply`, `isReplying`, `isInitializing`, `capabilities`, `conversationID`, `startSession({ conversationID? })`, `resumeLatestConversation()`, `sendUserMessage(text, { images?, documents? })`, `trySendUserMessage(text, { images?, documents? })` (from 0.5.0, resolves `{ status: "busy" }` instead of waiting for a running reply), `prepareDocument(file, name)`, `removeDocument(document)`, `sendContextualUpdate(text)`, `listConversations({ cursor? })`, `deleteConversation(id)`, `readImage(sequence, position)`, `getID()`, `endSession()`, `startSideConversation({ contextualUpdates? })` |
| `@usewisp/embed-react/useConversationStatus` | `useConversationStatus()` → `{ status, message?, retryAt?, limitScope? }` |
| `@usewisp/embed-react/useConversationControls` | `useConversationControls()` → the actions of `useConversation()` only |
| `@usewisp/embed-react/useConversationClientTool` | `useConversationClientTool(name, async (args, { signal }) => result)` |
| `@usewisp/embed-react/useDictation` | `status`, `inputLevel`, `text`, `partialText`, `capturing`, `confirmed`, `result`, `start({language, roomBytes}?)`, `stop()`, `cancel()` |
| `@usewisp/embed-react/conversationStore` | The types `Message` and `MessageImage`. From 0.5.0, an unchanged message keeps its object across updates |
| `@usewisp/embed-react/failureSentences` | `failureSentence(code, overrides?)` → a short English sentence for a failed answer's `failure` or the `error` status's `message`; `defaultFailureSentences`, `fallbackFailureSentence`. Needs 0.5.0 or later |
| `@usewisp/embed-sdk/toolRound` | `ToolDeclined` |
| `@usewisp/embed-sdk/messageImages` | `InvalidMessage` |
| `@usewisp/embed-sdk/messageDocuments` | `InvalidDocument`, the type `PreparedDocument` |
| `@usewisp/embed-sdk/client` | `createAssistantClient(...)`, the framework-free client for a frontend without React; `SessionTokenSourceError`, which `getSessionToken` throws when nobody, or another End User, is signed in, and `isSessionTokenSourceError(value)`, which also recognizes it from another copy of the SDK. Both need 0.5.0 or later |
| `@usewisp/embed-sdk/browserKeyStore` | `defaultKeyStore()`, `createMemoryKeyStore()`, `createIndexedDBKeyStore()`, the type `BrowserKeyStore` |
| `@usewisp/embed-protocol/sessionToken` | `sessionTokenSchema`, `SessionToken` (`{ token, expiresIn, expiresAt? }`) |
| `@usewisp/embed-protocol/turn` | `maxMessageBytes`: the largest message, 16,384 UTF-8 bytes |

Service URL: `https://api.embed.usewisp.io`.

### Assistant document

```json
{
  "name": "help-staging",
  "prompt": { "template": "You help {{firstName}} use the Acme project tracker.", "variables": ["firstName"] },
  "model": "deepseek-v4-1-flash",
  "limits": { "tokensPerEndUserPerDay": 100000, "concurrentTurnsPerEndUser": 1, "imageBytes": 2097152, "imagesPerMessage": 5 },
  "retentionMinutes": 60,
  "allowedOrigins": ["https://staging.example.com"],
  "dictation": false,
  "clientTools": [{ "name": "createTask", "description": "…", "parameters": { "type": "object", "properties": {} }, "timeoutSeconds": 30 }]
}
```

- `name`: 1 to 100 characters. No text field may contain a NUL character; the whole document is at most 256 KB.
- `prompt.template`: 1 character to 32 KB. `prompt.variables`: at most 50 unique camelCase names of at most 64 characters. Every `{{name}}` is declared in `variables` and every declared variable is used; `{{ name }}` with spaces or `{{{name}}}` is refused.
- `model`: an ID from `GET /v1/models`; optional on create (the default model is stored), required when replacing.
- `access`: `endUser` (default), `browserKey` or `noBackend`. Set on create; another value on a replace gets 409 `accessModeImmutable`. `publicAccess`: `true` or `false`, required on a `noBackend` Assistant and refused on the others.
- `limits`: `tokensPerEndUserPerDay` 1 to 1,000,000,000 and `concurrentTurnsPerEndUser` 1 to 100 are required; `imageBytes` 1 byte to 10 MB (default 2 MB), `imagesPerMessage` 0 to 20 (default 5, 0 for none), `documentBytes` 1 byte to 25 MB (default 10 MB) and `documentsPerMessage` 0 to 10 (default 5, 0 for none) are optional; `imagesPerMessage` × `imageBytes` must stay within 16 MB once encoded, for example 5 × 2 MB or 1 × 10 MB.
- Assistant-wide caps in `limits`, optional with a backend: `tokensPerDay` and `tokensPerMonth` 1 to 1,000,000,000,000, `concurrentTurns` 1 to 10,000, `attachmentBytesPerDay` 1 byte to 10 GiB, `concurrentDocumentReads` 1 to 5, `dictationSecondsPerDay` 1 to 86,400. A `noBackend` Assistant needs them as [Choose the access mode](#choose-the-access-mode) says.
- `retentionMinutes`: 15 to 5,256,000. Never 0.
- `allowedOrigins`: exact `https://host[:port]`, unique, at most 50; `http://` only on localhost.
- `realtimeDictation`: optional, default `false`; `true` needs `dictation: true`. It shows the text while the End User speaks, in the measured languages only: see the [dictation guide](dictation.md#follow-the-text-live).
- `clientTools`: at most 128. `name` 1 to 64 of `A-Za-z0-9_-`, unique in the Assistant; `description` 1 to 1,024 characters; `timeoutSeconds` 1 to 120 (default 30), and it must cover the user's confirmation.
- `parameters`: a JSON Schema (draft 2020-12) with `type: "object"`, at most 16 KB and 64 levels deep. Refused: `$ref`, `$dynamicRef`, `$recursiveRef`, `$dynamicAnchor`, `$recursiveAnchor`, `uniqueItems`, `contains`, `patternProperties`, `unevaluatedProperties`, `$async`, and objects or arrays inside `const` or `enum`. `pattern` uses RE2: no backreferences, no lookarounds, write `\x{XXXX}` instead of `\uXXXX`; all patterns of the Assistant together compile to at most 50,000 RE2 instructions, and a counted repetition such as `{0,1000}` costs that many copies. `format` is not checked, and unknown keywords are ignored, so spell keywords correctly.
- When a saved change takes effect: the prompt, model and tools from the next Turn, in running Conversations too; allowed origins and the dictation switches from the next browser request, and turning a dictation switch off ends running realtime dictations at once; retention at the next retention sweep, for existing Conversations too.

### Backend routes (through `server.request`, never plain HTTP)

| Method and path | Answer |
|---|---|
| `GET /v1/organization` | `{ organizationID, name, hasRecoveryKey, hasPasskeys }` |
| `GET /v1/models` | `{ models: [{ modelID, label, default, images, outputTokens, price, regions }] }` |
| `POST /v1/assistants` | 201 `{ assistantID, … }` |
| `GET /v1/assistants`, `GET /v1/assistants/{assistantID}` | The Assistants and their documents |
| `POST /v1/assistants/check` | 204 when the document would be saved, 400 with its issues otherwise; saves nothing |
| `PUT /v1/assistants/{assistantID}` | 200; replaces the whole document. `?ifUpdatedAt=<updatedAt>` replaces it only over that version, else 409 `assistantChanged` |
| `DELETE /v1/assistants/{assistantID}` | 204; deletes its Conversations too |
| `GET /v1/api-keys` | `{ apiKeys: [{ keyID, name, assistantIDs, createdByMember, createdAt, lastUsedAt, state, pendingUntil }] }`; `state` is `active` or `pending`, and an expired pending key is not listed. `createdByMember` is the Clerk user ID of the Member who requested the key, or who requested the key it was created with, or `null`. A key from `init` or from enrollment is always `null` |
| `POST /v1/api-keys` `{ name, assistantIDs? }` | 201 with `key`, shown once. From a Member in the Console: 202 with `state: "pending"` and `pendingUntil`, and no `key`; 409 `tooManyPendingKeys` at 20 pending keys |
| `DELETE /v1/api-keys/{keyID}` | 204; also deletes a pending key |
| `GET /v1/usage` | `{ month, organization: { monthlyTokenLimit, usedTokens, remainingTokens }, assistants: [{ assistantID, inputTokens, cachedInputTokens, outputTokens, dictatedSeconds }], assistantBudgets, unavailableAssistantBudgets }`. `assistantBudgets` has one row for each Assistant with a token cap or `concurrentTurns`, with its day and month token budgets and its running Turns, each `null` without that cap, and no row for the attachment, document-read or dictation caps; `unavailableAssistantBudgets` lists the Assistants whose caps could not be read: tell the human, who tells Wisp |
| `POST /v1/usage/end-users` `{ from, to, granularity?, endUserIDs?, usageGroupIDs? }` | The usage of the named End Users and usage groups, per bucket, Assistant and model |
| `PUT /v1/usage-groups/policy` `{ defaultMonthlyTokenLimit, required }` | The default monthly token limit of every usage group (`null` for none), and whether a mint needs a `usageGroupID` |
| `PUT /v1/usage-groups/limit` `{ usageGroupID, monthlyTokenLimit }` | The monthly token limit of one group; `null` gives it back the default |
| `POST /v1/usage-groups/read` `{ usageGroupIDs }` | Each group's limit, `usedTokens`, `heldTokens` and `remainingTokens` this UTC month |
| `PUT /v1/assistants/{assistantID}/knowledge-base/files/{fileID}` `{ name, mediaType, content }` | 202 with the file in state `indexing`; 200 for a `fileID` already stored. 415 `unsupportedFormat`, 413 `fileTooLarge`, 409 `knowledgeBaseFull` |
| `GET /v1/assistants/{assistantID}/knowledge-base` | `{ revision, files: [{ fileID, name, mediaType, bytes, state, passageCount, createdAt, updatedAt }] }` |
| `DELETE /v1/assistants/{assistantID}/knowledge-base/files/{fileID}` | 204 |
| `POST /v1/assistants/{assistantID}/end-user-conversations/search` `{ endUserID }` | Conversation IDs, dates and message counts; never content |
| `POST /v1/assistants/{assistantID}/end-user-conversations/delete` `{ endUserID, conversationIDs? }` | `{ deletedCount }` |

`request` returns a `Response`, or an object with `failure` when the channel failed. Check both.

Organization requests, the Console link, Member decisions, key approval and enrollment key rotation take no API key; a key signs each of them:

| Request | Signer |
|---|---|
| Organization request, enrollment, passkey registration, removal and list | The enrollment key |
| Console link, Member decision, pending key read and decision | The enrollment key, or a passkey of the Organization in the Console |
| Enrollment key rotation | The enrollment key, or the recovery key when the enrollment key is lost. The recovery key signs nothing else |
 Use the `embed-server` commands above, `@usewisp/embed-server/onboarding` (`requestOrganization`, `linkConsole`, `decideMember`) or `@usewisp/embed-server/keyApproval` (`readPendingKey`, `approvePendingKey`, `rejectPendingKey`, `rotateEnrollmentKey`).

### Statuses (`useConversation().status`)

| Status | Meaning | What the UI does |
|---|---|---|
| `connecting`, `connected` | Normal | — |
| `disconnected` | No session yet | Show the input |
| `limit` | A token or concurrency limit was reached | Show a message; disable Send until `retryAt` |
| `unavailable` | Transient network or service failure | Disable Send until `retryAt` if set; the next send tries again |
| `error` | A request failed | Show it; let the user retry |
| `attestation_failed` | The service's attestation did not verify | Stop. Tell the user and offer a page reload. Never offer a way around it |

### Limits to design for

- A message is at most 16 KB of text.
- A Turn lasts at most 5 minutes.
- One message gets at most 8 rounds of Client Tool calls, with at most 64 calls in a round (16 with an older SDK, which runs every handler of a round at once). The page runs at most five handlers of one round at the same time, in call order, so a handler must not wait for another call of the same round. A tool result over 32 KB is cut, and the results of one round share 512 KB: past 16 calls, each one is cut at 512 KB divided by the number of calls.
- An image is at most 10 MB (2 MB by default), and a message holds at most 20 (5 by default).
- A document is at most 25 MB (10 MB by default), and a message holds at most 10 (5 by default). An End User has at most 20 documents that no message took per Assistant, and each one is deleted after 15 minutes. The model reads at most 2 MB of documents in one request, the newest messages first.
- A Contextual Update is at most 4 KB, and the model sees the latest 10.
- A dictation clip is 0.5 seconds to 2 minutes and at most 4 MB.
- A Session Token lives 15 minutes; the SDK renews it two minutes before expiry by calling `getSessionToken` again.
- While the service is updated, requests can end `unavailable` for a few minutes.

## Before you say you are done

Check each line, and report the result to the human.

- [ ] `grep` the frontend source and build output for `wek_`, `apiKey`, `privateKey` and `PRIVATE KEY`: nothing found.
- [ ] Search the whole project, including backend code, config, test fixtures and git history, for real credential values: an API key (`wek_` followed by a long random string) or a PEM block (`-----BEGIN PRIVATE KEY-----`). Mentions of the prefix in docs or code are fine; an actual key is not. The backend reads the API key from the secret store and never reads the enrollment private key, and no code logs them, a minted Session Token or a request body sent to Wisp.
- [ ] No UI text, help page or marketing copy you wrote says that a voice feature on another provider has the Wisp Embed guarantee.
- [ ] The Session Token endpoint rejects unauthenticated requests, and reads `endUserID` and Prompt Variables only from the server-side session.
- [ ] Every side-effecting Client Tool awaits a confirmation card that renders the real arguments, and throws `ToolDeclined` on refusal.
- [ ] Every Client Tool handler calls the Organization's API with the user's own credentials; no handler sends arguments to a third party.
- [ ] Replies are rendered as text, or as Markdown with raw HTML disabled and no external images or resources.
- [ ] No `verification` prop in production code.
- [ ] With a backend, the provider has `endUserKey={endUserID}` or `key={endUserID}`, and no provider renders before the token source is ready.
- [ ] Each Assistant has the access mode that the human chose. A `noBackend` Assistant has the Assistant-wide caps, `imagesPerMessage` and `documentsPerMessage` at 0 unless the human wants attachments, and a prompt and Knowledge Base that any visitor may read. With a wallet scope, no provider renders while no wallet is connected.
- [ ] `attestation_failed` shows a stop message with a reload, and nothing else.
- [ ] Staging and production use different Assistants, and the Assistant documents are in the repository.
- [ ] The prompt template and every Prompt Variable hold nothing the End User may not read: no secret, internal URL, other user's data or confidential rule.
- [ ] Every Client Tool result holds only what the model needs; no field the user may not see.
- [ ] Every Knowledge Base file and every Contextual Update holds only what the End User may read.
- [ ] The pages that host the panel load only scripts the human has approved; list them in your report.
- [ ] No reply text reaches `dangerouslySetInnerHTML`, and no Markdown renderer loads images or resources from other origins.
- [ ] Account deletion in the product also calls `end-user-conversations/delete` for each Assistant.
- [ ] The human created the Organization, and the backend reads the API key from the secret store. After each `enroll`, the check (`checkOnlyKey`) ran and passed, or the human was told why not.
- [ ] The human stored the recovery private key offline, or set a recovery key on an Organization created before `init`, or was told why it matters. `.wisp-embed` is in `.gitignore`.

## What not to claim

When writing UI copy, docs or marketing for the Organization, stay within what [guarantee.md](guarantee.md) says. In particular:

- The Organization's own backend can act as any of its End Users. Do not write that "nobody at your company can read your conversations".
- Chat model providers are not verified by Wisp today; the verified chain ends at wisp-proxy for chat. Do not write that every step is verified.
- Only dictation through this SDK has the guarantee. Other voice features do not.
- Provider regions are not published. Do not name a region.
