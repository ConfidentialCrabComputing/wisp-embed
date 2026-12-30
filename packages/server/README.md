# Wisp Embed server package

The Organization's backend side of Wisp Embed: creating the Organization and its keys on the Organization's own machine, then minting Session Tokens and calling the API through the service's encrypted channel, never as plain HTTP.

```ts
import { enroll, generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import { createServerClient } from "@usewisp/embed-server/serverClient";

const server = createServerClient({ serviceURL, apiKey });
const token = await server.mintSessionToken({ assistantID, endUserID, usageGroupID, promptVariables }); // { token, expiresIn, expiresAt }; usageGroupID is optional
await server.request({ method: "GET", path: "/v1/assistants" });                          // a Response, or a channel failure
```

## Command line: `embed-server`

The package installs the `embed-server` command. Run it on the trusted machine that holds the enrollment private key (for `init`, the machine that will hold it), with `npx @usewisp/embed-server@<version> <command>` or `node_modules/.bin/embed-server <command>`. Pin `<version>`, so that the command itself does not change without your decision. The pin does not freeze its dependencies: a first `npx` run installs their newest versions in the allowed ranges.

| Command | What it does |
|---|---|
| `init --name <name>` | Creates the Organization. Before it sends anything, it prints the recovery private key once and asks for a confirmation that it is stored offline (`--recovery-out <file>` writes it there instead). Then it writes `enrollment-key.pem`, `recovery-key.pub` (public key only) and the first API key's secret (`api-key-secret`) to the directory, each a new 0600 file. It sends a request signed by the enrollment key, with the secret sealed to the TEE. The service creates the Organization "pending approval", binds both public keys and stores the first full-access key as a verifier only. The command then writes `organization.json` and `api-key` (`wek_…`), removes `api-key-secret`, prints the enrollment key fingerprint and exits. It does not wait for Wisp. Until Wisp approves, the key gets 403 `organizationPendingApproval` |
| `link-console <clerkOrganizationID> --member <clerkUserID>` | Links the Organization's own Clerk Organization to the Console and approves its first Member, after confirmation. It replaces any former link and its approved Members |
| `approve-member <clerkUserID>` | Lets a Member of the linked Clerk Organization use the Console, after confirmation. The service accepts a Member only when Clerk lists them in the linked Clerk Organization and the enrollment key or one of its passkeys approved them; otherwise 403 `memberPendingApproval` |
| `remove-member <clerkUserID>` | Stops a Member from using the Console, after confirmation |
| `approve <keyID>` | Reads the pending key a Member requested, shows its key ID, name, reach, requester (Clerk user ID) and dates, and asks for confirmation. Then it signs the decision with the enrollment key. The service creates the secret only then, and returns it sealed to this machine; the command prints it, or writes it with `--out`. Wisp and the Console never see it |
| `reject <keyID>` | Reads and shows the pending key in the same way, then deletes it after confirmation |
| `recovery-key` | Sets the Organization's recovery key, signed by the enrollment key, and prints its private key once, then asks for a confirmation that it is stored offline before anything is sent. With `--out <file>`, it writes the key to that new 0600 file instead; that file is removed only when the service refuses. The enrollment key can set a recovery key only when none is set (else `recoveryKeyLocked`) |
| `passkeys` | Lists the passkeys that sign Console actions for the Organization, with a request signed by the enrollment key |
| `remove-passkey <credentialID>` | Removes a passkey, after confirmation, so it can no longer sign |
| `assistants` | Lists the Assistants with their ID, name, access mode and public access. It signs with the API key, not the enrollment key |
| `assistant <assistantID>` | Prints an Assistant as JSON |
| `create-assistant --file <document.json> [--access endUser\|browserKey\|noBackend]` | Creates an Assistant from a JSON document and prints only its ID on stdout. `--access` sets the mode, which cannot change later. A `browserKey` Assistant keeps each Conversation for the End User and the Browser Key of the browser that created it. A `noBackend` Assistant is always created with `publicAccess` off, whatever the document says; `restore-assistant` turns it on after confirmation. A refused document prints each issue the service names. When the answer is lost, the Assistant may exist: run `assistants` before you create it again |
| `suspend-assistant <assistantID>` | Turns `publicAccess` off on a `noBackend` Assistant, after confirmation. No page gets a new Session Token and earlier tokens start no new Turn; Conversations stay, and a running Turn can still be stopped. It changes nothing but `publicAccess`, through `PUT /v1/assistants/{assistantID}/public-access`. After a conflict or a lost answer the command reads the Assistant again: it succeeds only if public access moved, and otherwise says that nothing changed. When public access is already off, it reads the Assistant and sends no change |
| `restore-assistant <assistantID>` | Turns `publicAccess` on again, in the same way. Before it asks, it shows the allowed origins, the token and concurrent-Turn caps, the attachment caps (`no cap` when one is unset), and the daily dictation allowance with whether realtime dictation is on, or that dictation is off. It refuses `--yes`, since it opens paid Turns to the allowed origins |
| `rotate` | Replaces the enrollment key with a new key pair. With `--recovery-private-key`, the service also removes every passkey. It writes the new private key to `<private-key>.next` first, and moves it in place only after the service accepted it. After a 4xx answer the service did not replace the key, and the command removes `<private-key>.next`; after a 5xx or a lost answer, the file stays. If `<private-key>.next` exists, an earlier rotation may have reached the service: the command stops and tells how to find which key the service holds |

| Option | Meaning |
|---|---|
| `--directory <path>` | The folder with `enrollment-key.pem` and `organization.json` (`{"organizationID", "serviceURL"}`); default `.wisp-embed`. `init` creates it with mode 0700 |
| `--name <name>` | `init`: the Organization's name |
| `--member <clerkUserID>` | `link-console`: the Clerk user ID of the first Member |
| `--organization <ID>` | The Organization ID; default from `organization.json` |
| `--private-key <file>` | The enrollment private key; default `<directory>/enrollment-key.pem` |
| `--service <URL>` | The service URL; default from `organization.json`, then `https://api.embed.usewisp.io`. `init` writes it to `organization.json` |
| `--out <file>` | `approve`: write the secret to this new file, mode 0600, instead of printing it. `recovery-key`: the new file for the recovery private key |
| `--recovery-out <file>` | `init`: write the recovery private key to this new 0600 file instead of printing it |
| `--revoke-all` | `rotate`: revoke every API key of the Organization, pending keys included, in the same step |
| `--recovery-private-key <file>` | `rotate`: sign with the recovery key, when the enrollment key is lost or stolen |
| `--api-key-file <file>` | Assistant commands: the file with the API key; default `<directory>/api-key` |
| `--file <file>` | `create-assistant`: the Assistant document, as JSON |
| `--access endUser\|browserKey\|noBackend` | `create-assistant`: the access mode |
| `--yes` | Do not ask for confirmation. `approve`, `link-console`, `approve-member` and `restore-assistant` refuse it, since they give access. Every confirmation needs a terminal |
| `--verification off` | Skip the attestation check; only for a service on localhost |

**`init` after a lost answer.** When `enrollment-key.pem`, `recovery-key.pub` and `api-key-secret` are all in the directory and `organization.json` is not, `init` sends the same keys and secret again, and the service answers 200 with the same Organization ID and key ID. A directory that holds only some of these files, or an `organization.json`, is refused. The service answers 409 `enrollmentKeyInUse` when another Organization holds the enrollment key, 429 `tooManyOrganizationRequests` when it got too many requests in the last hour, and 409 `requestReplayed` for a request it already got. Send the fingerprint to Wisp over a channel you trust: Wisp compares it before it approves. A request that Wisp does not approve within 30 days is deleted.

Until Wisp approves the Organization, every command that signs a request, except `link-console`, fails with 403 `organizationPendingApproval`. Without a Clerk link, `approve-member` and `remove-member` fail with 409 `clerkOrganizationNotLinked`. Check the requester before you approve: anyone who can act as a Member can request a key, Wisp included. If the key changed after the command read it, the service answers `pendingKeyChanged` and nothing changes. The command exits 0 on success, 1 on a refusal, a failure or a declined confirmation, and 2 on an unknown command. A refusal prints the service's `error` code.

## Key approval in code: `@usewisp/embed-server/keyApproval`

The commands use these functions. Each takes `{serviceURL, organizationID, privateKey, verification?, fetch?}`, signs a fresh request with `privateKey` (PKCS#8 PEM) and sends it through the attested channel with no credential.

- `readPendingKey(options, keyID)`: the pending key, `{keyID, name, assistantIDs, createdByMember, createdAt, pendingUntil}`.
- `approvePendingKey(options, pending)`: signs the key ID, `approve`, and the name and reach of `pending`, and returns the active key with its `key`.
- `rejectPendingKey(options, pending)`: signs `reject` in the same way; the service deletes the key.
- `rotateEnrollmentKey(options, {signer, enrollmentPublicKey, recoveryPublicKey?, revokeAllKeys})`: replaces the enrollment public key. `signer` is `enrollment` or `recovery`, and names the key that `privateKey` holds. Only the recovery key replaces a recovery key that is set.

## Onboarding in code: `@usewisp/embed-server/onboarding`

The `init`, `link-console`, `approve-member` and `remove-member` commands use these functions. Each sends a signed request through the attested channel with no credential.

- `generateAPIKeySecret()`: a new random secret for the first API key, 32 bytes in unpadded base64url.
- `fingerprintOfPublicKey(publicKey)`: the fingerprint of an enrollment public key, eight groups of four hex digits of its SHA-256. The Operator page shows the same text.
- `requestOrganization({serviceURL, verification?, fetch?}, {name, enrollmentPrivateKey, enrollmentPublicKey, recoveryPublicKey, apiKeySecret})`: asks for a new Organization, signed by the enrollment key, and returns `{organizationID, keyID, apiKey}`. The service answers 201 for a new Organization, or 200 with the same IDs when the same keys and secret arrive again. Save the keys and the secret before the call, so that a retry after a lost answer sends the same values.
- `linkConsole(options, {clerkOrganizationID, memberUserID})`: links the Clerk Organization and approves its first Member.
- `decideMember(options, {memberUserID, decision})`: `decision` is `approve` or `remove`.

`options` is `SignerOptions` (below).

## Signed requests: `@usewisp/embed-server/signedRequests`

- `SignerOptions`: `{serviceURL, organizationID, privateKey, verification?, fetch?}`, taken by the functions of `keyApproval` and `onboarding`.
- `publicKeyOf(privateKey)`: the public key of an Ed25519 private key, in the encoding the service takes.
- `KeyApprovalFailed`: the error of every signed request. Its `failure` is a channel failure, `invalidPrivateKey`, `unexpectedBody`, or `refused` with the HTTP status and the service's `error` code.

For Organizations: [guide for AI coding agents](../../docs/organizations/agent-guide.md), [quick start](../../docs/organizations/quick-start.md), [integration requirements](../../docs/organizations/integration-requirements.md) and [the guarantee](../../docs/organizations/guarantee.md). `examples/quickStartBackend.ts` is the quick start's backend code, type-checked with this package.
