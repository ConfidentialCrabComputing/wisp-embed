# Wisp Embed server package

The Organization's backend side of Wisp Embed: enrolling the backend with its own key pair, then minting Session Tokens and calling the API through the service's encrypted channel, never as plain HTTP.

```ts
import { enroll, generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import { createServerClient } from "@usewisp/embed-server/serverClient";

const server = createServerClient({ serviceURL, apiKey });
const token = await server.mintSessionToken({ assistantID, endUserID, promptVariables }); // { token, expiresIn, expiresAt }
await server.request({ method: "GET", path: "/v1/assistants" });                          // a Response, or a channel failure
```

## Command line: `embed-server`

The package installs the `embed-server` command. Run it on the trusted machine that holds the enrollment private key, with `npx @usewisp/embed-server@<version> <command>` or `node_modules/.bin/embed-server <command>`. Pin `<version>`, so that the code that reads the private key does not change without your decision.

| Command | What it does |
|---|---|
| `approve <keyID>` | Reads the pending key a Member requested, shows its key ID, name, reach, requester (Clerk user ID) and dates, and asks for confirmation. Then it signs the decision with the enrollment key. The service creates the secret only then, and returns it sealed to this machine; the command prints it, or writes it with `--out`. Wisp and the Console never see it |
| `reject <keyID>` | Reads and shows the pending key in the same way, then deletes it after confirmation |
| `recovery-key` | Sets the Organization's recovery key, signed by the enrollment key, and writes its private key to a new 0600 file first (`<directory>/recovery-key.pem`, or `--out`). Move it offline. The file is removed only when the service refuses. The enrollment key can set a recovery key only when none is set (else `recoveryKeyLocked`) |
| `rotate` | Replaces the enrollment key with a new key pair. It writes the new private key to `<private-key>.next` first, and moves it in place only after the service accepted it. If `<private-key>.next` exists, an earlier rotation may have reached the service: the command stops |

| Option | Meaning |
|---|---|
| `--directory <path>` | The folder with `enrollment-key.pem` and `organization.json` (`{"organizationID", "serviceURL"}`); default `.wisp-embed` |
| `--organization <ID>` | The Organization ID; default from `organization.json` |
| `--private-key <file>` | The enrollment private key; default `<directory>/enrollment-key.pem` |
| `--service <URL>` | The service URL; default from `organization.json`, then `https://api.embed.usewisp.io` |
| `--out <file>` | `approve`: write the secret to this new file, mode 0600, instead of printing it. `recovery-key`: the new file for the recovery private key |
| `--revoke-all` | `rotate`: revoke every API key of the Organization, pending keys included, in the same step |
| `--recovery-private-key <file>` | `rotate`: sign with the recovery key, when the enrollment key is lost or stolen |
| `--yes` | Do not ask for confirmation |
| `--verification off` | Skip the attestation check; only for a service on localhost |

Check the requester before you approve: anyone who can act as a Member can request a key, Wisp included. If the key changed after the command read it, the service answers `pendingKeyChanged` and nothing changes. The command exits 0 on success, 1 on a refusal or a failure, and 2 on an unknown command.

## Key approval in code: `@usewisp/embed-server/keyApproval`

The commands use these functions. Each takes `{serviceURL, organizationID, privateKey, verification?, fetch?}`, signs a fresh request with `privateKey` (PKCS#8 PEM) and sends it through the attested channel with no credential.

- `readPendingKey(options, keyID)`: the pending key, `{keyID, name, assistantIDs, createdByMember, createdAt, pendingUntil}`.
- `approvePendingKey(options, pending)`: signs the key ID, `approve`, and the name and reach of `pending`, and returns the active key with its `key`.
- `rejectPendingKey(options, pending)`: signs `reject` in the same way; the service deletes the key.
- `rotateEnrollmentKey(options, {signer, enrollmentPublicKey, recoveryPublicKey?, revokeAllKeys})`: replaces the enrollment public key. `signer` is `enrollment` or `recovery`, and names the key that `privateKey` holds. Only the recovery key replaces a recovery key that is set.
- `publicKeyOf(privateKey)`: the public key of an Ed25519 private key, in the encoding the service takes.

A failure throws `KeyApprovalFailed`, whose `failure` is a channel failure, `invalidPrivateKey`, `unexpectedBody`, or `refused` with the HTTP status and the service's `error` code.

For Organizations: [guide for AI coding agents](../../docs/organizations/agent-guide.md), [quick start](../../docs/organizations/quick-start.md), [integration requirements](../../docs/organizations/integration-requirements.md) and [the guarantee](../../docs/organizations/guarantee.md). `examples/quickStartBackend.ts` is the quick start's backend code, type-checked with this package.
