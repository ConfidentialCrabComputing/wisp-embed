---
description: "Create the Organization, configure staging and production Assistants, mint Session Tokens and connect the React SDK."
sidebar_label: "Quick start"
---

# Quick start

From nothing to an assistant panel in the Organization's product: create the Organization, configure an Assistant, mint Session Tokens on the backend and connect the React SDK. Read [the guarantee](guarantee.md) and [the integration requirements](integration-requirements.md) before going live.

**Integrating with an AI coding agent?** Give it [agent-guide.md](agent-guide.md): the same integration in one self-contained file, with the rules it must follow and the checks it must run. [`/llms.txt`](https://docs.embed.usewisp.io/llms.txt) lists every page.

The code below comes from two files type-checked with the repository, which hold its helpers too: the backend parts are `packages/server/examples/quickStartBackend.ts`, the frontend part is `packages/react/examples/quickStartPanel.tsx`.

Install the packages from npm. The backend needs:

```sh
npm install @usewisp/embed-server @usewisp/embed-protocol
```

The frontend needs:

```sh
npm install @usewisp/embed-react @usewisp/embed-sdk @usewisp/embed-protocol
```

## What you need

- A backend with its own signed-in sessions and a secret store.
- A React 18.3 or 19 frontend served over HTTPS from an origin you control.
- A trusted machine with Node.js for the `embed-server` commands. It holds the enrollment private key.
- The service URL: `https://api.embed.usewisp.io`.

## 1. Create the Organization, on a trusted machine

Run `init` once, on a trusted machine of your team. It makes the keys that prove the Organization is yours, and asks Wisp for the Organization. `<version>` is the exact version of `@usewisp/embed-server` that your backend installed. Pin it, so that the command itself does not change without your decision. The pin does not freeze the packages it depends on: a first `npx` run installs their newest versions in the allowed ranges.

```sh
npx @usewisp/embed-server@<version> init --name "Acme"
```

- **Before it sends anything**, the command prints the recovery private key once and asks you to confirm that you stored it offline (`--recovery-out <file>` writes it to a file of your choice instead). Then it writes three new files to `.wisp-embed` (or `--directory`), each with mode 0600: `enrollment-key.pem`, `recovery-key.pub` (the public key only) and a temporary file with the secret of the first API key.
- It signs the request with the enrollment key and sends it through the attested channel, with no credential. The secret travels only inside the channel, sealed to the service's TEE.
- The service creates the Organization in the state "pending approval" and binds both public keys to it. It stores the first full-access API key as a verifier only, and answers with the Organization ID and the key ID.
- The command writes `organization.json` (`{"organizationID", "serviceURL"}`) and `api-key` (the full key, `wek_…`), and removes the temporary secret file. It prints the fingerprint of the enrollment public key, and stops. It does not wait for Wisp.
- **If the answer is lost** (a network failure after sending), run the same command again in the same folder. It sends the same keys and secret, and the service answers with the same Organization ID and key ID. The command refuses a folder that holds only some of these files.
- The service refuses with 409 `enrollmentKeyInUse` when another Organization holds the enrollment key, and with 429 `tooManyOrganizationRequests` when it got too many requests in the last hour. 409 `requestReplayed` means that the service already got this signed request.

**Send the fingerprint to Wisp** over a channel that you already trust. Wisp compares it with the fingerprint of your request, sets the monthly token limit, and approves the request or rejects it. Wisp deletes a request that it does not approve within 30 days. Until Wisp approves, the API key and the Members get 403 `organizationPendingApproval`. After the approval, the key works with no action from you. Wisp never receives the API key or a private key, and cannot change the public keys or the first API key of a request.

Then:

- Copy the API key from `.wisp-embed/api-key` to the backend's secret store. It never goes into frontend code.
- Keep the recovery private key offline, away from the enrollment key. It replaces the enrollment key when that key is lost or stolen.
- Keep `enrollment-key.pem` on the trusted machine. It approves API keys and Members.
- Keep `.wisp-embed` out of the repository.

The other `embed-server` commands of this page run on the same machine. They read `enrollment-key.pem` and `organization.json` in `.wisp-embed`; `--private-key <file>` and `--organization <ID>` replace these files.

**In the browser.** After you sign in to the Console at `https://embed.usewisp.io`, its **Choose an Organization** screen does the same steps with keys that your browser makes. You download both key files before the Console sends anything. The Console does not store or send the private keys, and shows the API key once. It then offers to add a passkey, signed with the enrollment key still in memory; you can skip this step. Wisp serves that page, so whoever deploys it can change the code that holds the keys. Its code is open source. If you do not want to trust the served page, use the command.

## 2. Enroll a new key after a rotation

`init` gives the first API key. `enroll` gets a new full-access API key, signed by the enrollment key, for example after a rotation (see [If a credential leaks](#if-a-credential-leaks)). It goes through the attested channel. `enroll` checks the service's quote before sending, and refuses an answer that names another Organization than the one you asked for (`wrongOrganization`). Do not start from a key someone handed you.

```ts
import { enroll } from "@usewisp/embed-server/enrollment";
import { createServerClient } from "@usewisp/embed-server/serverClient";

export const serviceURL = "https://api.embed.usewisp.io";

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
```

`expectStatus` turns a channel failure or an unexpected HTTP status into an error; `revokeLostKeys` is explained below. Both are in the example file.

- **Save the key at once.** `save` writes the key (`wek_…`, shown only once), its key ID and the request ID to the backend's secret store, marked as not yet checked. Then run `checkOnlyKey`. If the check fails on a network error, run it again with the saved key; do not enroll again. Use the key only once the check has passed.
- **When the check applies.** Run it when the Organization holds no other key of yours: after `rotate --revoke-all` and `enroll`, or after the first enrollment of an Organization that Wisp created before `init`. Then every key you did not receive must name a Member who requested it. A key you did not receive with no requester means that someone else holds the enrollment key: do not use that Organization. Keep the key ID of every key you create later, for the same check.
- **Keys a Member requested.** `checkOnlyKey` returns the keys Members requested in the Console, pending or active, each with the Clerk user ID of its Member (`createdByMember`). Check with your team that they requested them. Reject a pending key that nobody on your team requested (see [Approve a key a Member requested](#approve-a-key-a-member-requested)). An active key that your team did not approve means someone else held the enrollment key: do not use that Organization.
- **If the answer to `enroll` is lost** (a network failure after sending), the service may still have created a key you never saw. The thrown `EnrollmentFailed` carries the `requestID`; keep it, enroll again, and pass it to `checkOnlyKey` in `lostRequestIDs`. The lost key's name ends with the first 16 characters of that request ID, so `revokeLostKeys` revokes it before the check.

### Set a recovery key on an older Organization

`init` sets the recovery key. An Organization that Wisp created before `init`, from a public key that you sent, has none. Set it right after the first enrollment of that Organization. Put its Organization ID in `.wisp-embed/organization.json` (`{"organizationID": "<Organization ID>"}`) and its enrollment private key in `.wisp-embed/enrollment-key.pem` (mode 0600), then run:

```sh
npx @usewisp/embed-server@<version> recovery-key
```

- The command prints the recovery private key once and asks you to confirm that you stored it offline, before the service stores the public key. With `--out <file>`, it writes the key to that new 0600 file instead. Keep it away from the enrollment key. The command does not change the enrollment key or the API keys.
- The enrollment key can set a recovery key only when none is set. Only the recovery key replaces a recovery key that is set.
- **If the command fails with `recoveryKeyLocked` right after your first enrollment**, someone else set a recovery key on this Organization. Do not use that Organization; ask for a new one.

### If a credential leaks

`rotate` makes a new enrollment key pair. It writes the new private key to `enrollment-key.pem.next`, and moves it over `enrollment-key.pem` only after the service accepted it. With `--revoke-all`, the same step revokes every API key of the Organization, pending keys included. A full-access API key cannot replace the enrollment key.

- **Leaked API key:** run `npx @usewisp/embed-server@<version> rotate --revoke-all`. Then enroll the backend again with the new private key, run `checkOnlyKey`, and create again the restricted keys your backend needs.
- **Leaked or lost enrollment private key:** run `npx @usewisp/embed-server@<version> rotate --recovery-private-key <file> --revoke-all`, with the recovery private key in `<file>`. Then enroll again as above. The rotation does not remove the Members or the Console link that the thief may have approved: run `link-console` again with the new key. It replaces the link and removes every approved Member except the one it names. Then approve the other Members again. The recovery rotation also removes every passkey; add them again with the new key. Without a recovery key, whoever holds a stolen enrollment key can set their own recovery key first.
- **Lost enrollment key and lost recovery key:** no command can save the Organization. Create a new one with `init` in a new folder.
- A Session Token minted with a leaked key before the rotation still works for up to 15 minutes.

## 3. Configure two Assistants: staging and production

An Assistant is one assistant in your product: its prompt, model, Client Tools, limits, retention, allowed origins and dictation switch. Make one for staging and one for production, and keep both in step.

**Over the API.** Every call goes through the encrypted channel with your API key (`server.request`), never as plain HTTP.

```ts
export function helpAssistant(name: string, origin: string) {
  return {
    name,
    prompt: { template: "You help {{firstName}} use the Acme project tracker. Decline anything unrelated to it.", variables: ["firstName"] },
    model: "qwen3-8-27b",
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
```

`createAssistant` posts the document to `/v1/assistants` and returns the new `assistantID`; `replaceAssistant` puts the whole document to `/v1/assistants/{assistantID}` (both in the example file). The document's rules are in `packages/service/README.md`, "Assistants". `GET /v1/models` lists the models you can name.

- Every `{{name}}` in the template is a Prompt Variable declared in `variables`, and its value comes from the Session Token (step 4).
- `allowedOrigins` lists the exact origins your pages are served from. A browser request from any other origin is refused, so another website cannot use a token in a visitor's browser. It does not stop code that holds a token outside a browser, or a script running in your own pages: a token is a bearer credential for its 15 minutes.
- `retentionMinutes` is at least 15. An Organization that wants nothing kept deletes the Conversation when the panel closes.
- `timeoutSeconds` covers the End User's confirmation (step 5), so give a confirming tool enough time.

**In the Console.** The approved Members of your Clerk Organization can do the same at `https://embed.usewisp.io`, once you link it (see [Link the Console](#link-the-console)). They can also request API keys there. A requested key is pending: it has no secret and authenticates nothing until the holder of the enrollment private key approves it (below). With the command, the Console never sees a key's secret; an approval in the browser shows it once on that page. It lists each key with the Member who requested it. A key created with a key a Member requested lists that Member too. A key from `init` or from enrollment lists as Backend.

**Changing a prompt.** Make the change on the staging Assistant, try it, then make the same change on the production Assistant. A saved change applies from the next Turn, in running Conversations too. There are no versions: undoing a change is editing it back, so keep your Assistant documents in your own repository.

### Link the Console

The Console uses your own Clerk Organization. Wisp cannot link a Clerk Organization to yours: only the enrollment key, or a passkey that it registered, does it.

1. Sign in to the Console with any account, and create a Clerk Organization from the Organization switcher.
2. The Console shows **Set up Wisp for** your Clerk Organization. **Link it** there does the link with your enrollment key file or one of its passkeys.
3. Or, to keep the enrollment key off the browser, run this command on the machine that holds the enrollment private key, with your pinned version and those two IDs:

```sh
npx @usewisp/embed-server@<version> link-console <clerkOrganizationID> --member <clerkUserID>
```

- The command shows both IDs and asks for your confirmation. Answer yes only when both IDs are yours. Then it signs both IDs with the enrollment key.
- In one step, the service links the Clerk Organization and approves that user as the first Member. The link replaces any former link of the Organization, and removes the Members that the former link approved.
- One Clerk Organization links to one Organization only. The service refuses a Clerk Organization that another Organization holds with 409 `clerkOrganizationAlreadyLinked`.

**In the browser.** On **Set up Wisp**, **Link it** asks for the Wisp Organization ID, then a passkey or your enrollment key file, then shows both Clerk IDs before it links them. The Console does not store or send the private key.

### Approve a Member

The service accepts a Member only when Clerk lists them in the linked Clerk Organization **and** the enrollment key, or one of your passkeys, approved them. A person who joins the Clerk Organization gets 403 `memberPendingApproval` until then, and the Console asks them to have you approve them in its Members screen. A pending Member who holds the enrollment key file or a passkey of the Organization can approve themself on that screen. Wisp cannot add a Member: the enrollment key or a passkey approves each one.

```sh
npx @usewisp/embed-server@<version> approve-member <clerkUserID>
npx @usewisp/embed-server@<version> remove-member <clerkUserID>
```

- Each command shows the Clerk user ID and asks for your confirmation. Approve only a user ID that a person you know sent you.
- `remove-member` refuses the Member from their next request. Remove them from the Clerk Organization too.
- Without a link, both commands fail with 409 `clerkOrganizationNotLinked`. `remove-member` fails with 404 `memberNotFound` for a user who is not approved.

**In the browser.** On the Members page, **Approve or remove Members in the browser** signs with a passkey of the Organization or reads your enrollment key file. Each Member row then has **Approve** and **Remove**.

### Sign Console actions with a passkey

So that the enrollment key file can stay offline, add a passkey: in the Console, **Enrollment key**, **Passkeys**, **Add or remove passkeys**. Choose the enrollment key file once, name the passkey, and select **Add a passkey**: the browser makes the passkey, and the enrollment key signs its registration. The Console link, Member approvals and key approvals then offer **A passkey**, and the browser asks for it at each confirmation. Only the enrollment key file adds or removes a passkey, replaces the enrollment key or sets the recovery key.

- The page never reads the passkey's private key, but it chooses what the passkey signs, and the passkey prompt does not show the decision. To keep a decision away from the served page, use the commands.
- `npx @usewisp/embed-server@<version> passkeys` lists the passkeys; `remove-passkey <credentialID>` removes one. Remove a passkey at once when the device that holds it is lost.
- A synced passkey (iCloud Keychain, Google Password Manager) is as safe as the account that syncs it.

### Approve a key a Member requested

A pending key expires after 24 hours. To activate it, run this command on the machine that holds the enrollment private key (see [step 1](#1-create-the-organization-on-a-trusted-machine) for the files), with the key ID that the Console shows:

```sh
npx @usewisp/embed-server@<version> approve <keyID> --out <file>
```

- The command reads the pending key from the service through the attested channel, not from the Console. It shows the key ID, the name, the reach, the requester (a Clerk user ID) and the dates, and asks for your confirmation.
- **Check the requester before you approve.** Anyone who can act as a Member can request a key: your Members, your Clerk administrators, Wisp through the Console's Clerk application, Clerk, and whoever serves the Console. Approve only a key that a person you know requested, and give its secret only to that person.
- On approval, the command signs your decision with the enrollment key: the key ID, the decision, and the name and reach as shown. The service creates the secret only then, and sends it back sealed to this machine. With `--out`, the command writes it to a new file with mode 0600; without it, the command prints it. Wisp and the Console never see it.
- If the key changed after the command read it, the service refuses with `pendingKeyChanged` and changes nothing. Run the command again and read the new values.
- `npx @usewisp/embed-server@<version> reject <keyID>` deletes the pending key. A Member can also delete it in the Console.

## 4. Mint Session Tokens on the backend

The browser never holds an API key. It asks your backend for a Session Token, and the backend mints one for the End User it has signed in.

```ts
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

- Mount `answerSessionTokenRequest` behind your own authentication, for example at `POST /api/wisp/session-token`, and pass it the user from your session.
- **`endUserID` and Prompt Variables come from your session**, never from the request body or anything else the browser sends. The service believes whatever End User ID the backend names, so this is what keeps one End User out of another's history.
- Keep one `ServerClient` per process (`createServerClient({ serviceURL, apiKey })`); it holds the encrypted channel and reopens it when needed.
- A token lives 15 minutes; the SDK asks for a new one before it expires. Return the whole minted object (`{token, expiresIn, expiresAt}`), not just the token string.
- `mintSessionToken` throws `MintFailed` when the service is unreachable or refuses; answer the browser with an error, and the SDK retries on its next request.

## 5. Connect the React SDK

```tsx
async function getSessionToken(): Promise<SessionToken> {
  const response = await fetch("/api/wisp/session-token", { method: "POST", credentials: "same-origin" });
  if (!response.ok) {
    throw new Error(`Session Token request failed with HTTP ${response.status}`);
  }
  return sessionTokenSchema.parse(await response.json());
}

export function HelpPanel(props: PanelProps) {
  return (
    <ConversationProvider key={props.endUserID} serviceURL={serviceURL} assistantID={props.assistantID} getSessionToken={getSessionToken}>
      <Chat confirmTask={props.confirmTask} createTask={props.createTask} />
    </ConversationProvider>
  );
}
```

- `getSessionToken` returns the full `SessionToken` object; `sessionTokenSchema` (from `@usewisp/embed-protocol/sessionToken`) checks its shape.
- `key={endUserID}` remounts the provider when the signed-in End User changes, so nothing carries over from one End User to the next.
- Imports: `ConversationProvider` from `@usewisp/embed-react/conversationProvider`, the hooks from `@usewisp/embed-react/useConversation`, `@usewisp/embed-react/useConversationClientTool` and `@usewisp/embed-react/useDictation`.

Inside the provider, the chat:

```tsx
const { status, retryAt, messages, reply, isReplying, startSession, sendUserMessage, getID } = useConversation();

useConversationClientTool("createTask", async (args, { signal }) => {
  const task = taskDraftOf(args);
  if (!(await props.confirmTask(task, signal))) {
    throw new ToolDeclined();
  }
  return props.createTask(task, signal);
});

useEffect(() => {
  if (dictation.text) {
    setDraft(dictation.text);
  }
}, [dictation.text]);
```

- **Client Tools run in the browser**, in the End User's session. `confirmTask` is your own confirmation card showing `projectID` and `title` as they are in the call; `createTask` calls your API, which checks the End User's permissions. Throwing `ToolDeclined` (from `@usewisp/embed-sdk/toolRound`) tells the model the End User refused.
- **Starting.** `startSession()` gives the Conversation an ID and sends nothing; the first `sendUserMessage(text)` stores it. `startSession({ conversationID })` reopens an earlier one.
- **Replies are Markdown.** The example shows them as plain text. If you render Markdown, render it without raw HTML and without loading anything from outside your origins.
- **Dictation.** `dictation.start()` records and `dictation.stop()` sends the clip; the transcript arrives in `dictation.text` once it is back. Put it in the input and let the End User read and send it; it becomes part of the Conversation only when sent. The Assistant's `dictation` must be `true`.

## 6. Handle the statuses

`useConversation().status` is one of `disconnected`, `connecting`, `connected`, `error`, `limit`, `unavailable` or `attestation_failed`.

- **`attestation_failed`:** the service's quote did not match the published pins. The SDK instance stops for good and sends nothing more. Tell the End User and offer a reload; a reload (or remounting the provider) starts a new instance that verifies again.
- **`unavailable`:** a transient failure of the connection or the service: the channel could not be set up (the SDK's `channelFailed`: network, service restarting, pins or Intel collateral unreachable), the service was busy, or a reply was lost or broken on the way. Nothing is stopped, and no message or tool result is sent again on its own: the next request you make tries again. The provider does keep reading the Conversation's history in the background, with backoff, after a send whose answer was lost and when it reopens a Conversation, until the read succeeds or the session ends. `retryAt`, when set, is when the service asked to be tried again; the SDK waits for it only before a new handshake, so keep Send disabled until then (the example does).
- **`limit`:** a token or concurrency limit was reached; `retryAt` says when to try again.
- **Re-verification** happens on the first request once the channel is 15 minutes old or after a Session Token renewal, never on a timer. The React provider opens a channel when it mounts, to read the service's capabilities; after that an idle panel makes no request to the service, but still calls your `getSessionToken` two minutes before each token expires, to have a fresh one ready.
- **Deploys.** A deploy stops the service for about two and a half minutes; requests in that window end `unavailable`. A reply that was streaming when the service stopped is not resent: the SDK reads the Conversation's history and shows what was stored. In a short window right after a deploy, a browser can still read the previous pins and stop with `attestation_failed`; a reload fixes it.

## 7. Before going live

- Go through the [integration requirements](integration-requirements.md); none of them is checked by the service.
- Store the recovery private key offline (step 1). On an Organization created before `init`, set a recovery key first (step 2).
- Delete or keep: decide the retention of each Assistant, and whether the panel deletes its Conversation when closed (`deleteConversation`).
- Wire End User erasure into your account deletion: `POST /v1/assistants/{assistantID}/end-user-conversations/delete` with `{ endUserID }`, under your API key.
- Keep `verification` unset in production.
