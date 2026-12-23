---
description: "Reference of the embed-server command: every command and option, the files it keeps in .wisp-embed, and its exit codes."
sidebar_label: "Command line"
---

# Command line

The `embed-server` command does everything that needs the enrollment key, on your own machine: creating the Organization, approving keys and Members, and replacing keys. With an API key, it also lists and creates Assistants and suspends their public access. Each command also exists in the [Console](console.md).

```sh
npx @usewisp/embed-server@<version> <command>
```

Run it on the trusted machine that holds the enrollment key. `<version>` is the exact version of `@usewisp/embed-server` that your backend installs: pin it, so that the command does not change without your decision. Inside a project that installed the package, `node_modules/.bin/embed-server <command>` is the same.

## Commands

| Command | What it does | Guide |
|---|---|---|
| `init --name <name>` | Creates the Organization: makes the enrollment key, the recovery key and the first API key, and sends the request to Wisp | [Create your Organization](organization.md) |
| `link-console <clerkOrganizationID> --member <clerkUserID>` | Links the Console to the Organization and approves its first Member | [Members](members.md#link-the-console-to-an-organization-made-with-the-command-line) |
| `approve-member <clerkUserID>` | Lets a Member use the Console | [Members](members.md#approve-a-member) |
| `remove-member <clerkUserID>` | Stops a Member from using the Console | [Members](members.md#remove-a-member) |
| `approve <keyID>` | Shows an API key request and, after your confirmation, activates it and gives its secret | [API keys](api-keys.md#approve-a-requested-key) |
| `reject <keyID>` | Shows an API key request and deletes it | [API keys](api-keys.md#approve-a-requested-key) |
| `passkeys` | Lists the Organization's passkeys | [Passkeys](members.md#passkeys) |
| `remove-passkey <credentialID>` | Removes a passkey | [Passkeys](members.md#passkeys) |
| `rotate` | Replaces the enrollment key with a new one | [Lost or leaked keys](key-recovery.md) |
| `recovery-key` | Sets the recovery key on an Organization that has none | [Lost or leaked keys](key-recovery.md#an-organization-without-a-recovery-key) |
| `assistants` | Lists the Assistants with their ID, name, access mode and public access | [Assistants](#assistants) |
| `assistant <assistantID>` | Prints an Assistant as JSON | [Assistants](#assistants) |
| `create-assistant --file <document.json> [--access endUser\|browserKey\|noBackend]` | Creates an Assistant from a JSON document and prints its ID | [Choose the access mode](assistants.md#choose-the-access-mode) |
| `suspend-assistant <assistantID>` | Turns public access off on a `noBackend` Assistant | [Suspend public access](static-sites.md#suspend-public-access) |
| `restore-assistant <assistantID>` | Turns public access on again on a `noBackend` Assistant | [Suspend public access](static-sites.md#suspend-public-access) |

Every command that gives access shows what it is about to sign and asks you to confirm in the terminal.

## Options

| Option | Meaning |
|---|---|
| `--directory <path>` | The folder with the key and `organization.json`. Default `.wisp-embed` |
| `--organization <ID>` | The Organization ID. Default: from `organization.json` |
| `--private-key <file>` | The enrollment private key. Default: `<directory>/enrollment-key.pem` |
| `--service <URL>` | The service URL. Default: from `organization.json`, then `https://api.embed.usewisp.io` |
| `--name <name>` | `init`: the Organization's name |
| `--recovery-out <file>` | `init`: write the recovery private key to this new file instead of printing it |
| `--member <clerkUserID>` | `link-console`: the first Member |
| `--out <file>` | `approve`: write the key's secret to this new file instead of printing it. `recovery-key`: the file for the recovery private key |
| `--revoke-all` | `rotate`: also revoke every API key of the Organization, pending requests included |
| `--recovery-private-key <file>` | `rotate`: sign with the recovery key, when the enrollment key is lost or stolen |
| `--api-key-file <file>` | The Assistant commands: the file with the API key. Default: `<directory>/api-key` |
| `--file <file>` | `create-assistant`: the Assistant document, as JSON |
| `--access endUser\|browserKey\|noBackend` | `create-assistant`: the access mode. It replaces the `access` of the document |
| `--yes` | Do not ask for confirmation. `approve`, `link-console`, `approve-member` and `restore-assistant` refuse it, since they give access |

## The `.wisp-embed` folder

`init` creates it, readable by you alone. Keep it out of the repository.

| File | What it is |
|---|---|
| `enrollment-key.pem` | The enrollment private key. The other commands read it |
| `recovery-key.pub` | The recovery public key. The private key is printed once and never written here |
| `organization.json` | `{ "organizationID", "serviceURL" }` |
| `api-key` | The first API key. Copy it to your backend's secret store |

The key files have the same format as the Console's downloads, so each tool reads the other's files.

## Results

The command exits 0 on success, 1 on a refusal, a failure or a declined confirmation, and 2 on an unknown command. A refusal prints the service's code.

| Code | Meaning |
|---|---|
| `organizationPendingApproval` | Wisp has not approved the Organization yet. Until then only `link-console` works |
| `clerkOrganizationNotLinked` | `approve-member` or `remove-member` before `link-console` |
| `clerkOrganizationAlreadyLinked` | That Organization of the Console is linked to another Wisp Organization |
| `memberNotFound` | `remove-member` for a user who is not approved |
| `pendingKeyChanged` | The key request changed after the command read it. Run the command again |
| `recoveryKeyLocked` | A recovery key is already set. Only the recovery key replaces it |
| `enrollmentKeyInUse` | Another Organization holds this enrollment key |
| `tooManyOrganizationRequests` | Too many new Organizations in the last hour. Try again later |
| `forbidden` | `create-assistant` with a key that does not reach every Assistant |
| `assistantNotFound` | No Assistant has this ID, or the key does not reach it |

## Assistants

The Assistant commands sign with an API key, not with the enrollment key. They read it from `<directory>/api-key`, which `init` writes, or from `--api-key-file`. They need `@usewisp/embed-server` 0.5.0 or later.

- **`create-assistant`** needs a key that reaches every Assistant. It posts the document of `--file` and prints only the new Assistant ID. `--access` sets the [access mode](assistants.md#choose-the-access-mode), which cannot change later; without it, the `access` of the document applies, and `endUser` when the document has none. A refused document prints each issue that the service names. When the answer is lost, the Assistant may exist: run `assistants` before you create it again.
- **A `noBackend` Assistant** is always created with public access off, whatever the document says. Check it, then turn access on with `restore-assistant`.
- **`suspend-assistant`** asks for confirmation, then turns public access off. No page gets a new Session Token, and earlier tokens start no new Turn. Conversations stay, and a running Turn can still be stopped.
- **`restore-assistant`** shows the allowed origins, the token and concurrent-Turn caps, the attachment caps and the daily dictation allowance of the Assistant, with whether realtime dictation is on, or that dictation is off, asks for confirmation, then turns public access on. It refuses `--yes`, since it opens paid Turns to the allowed origins. It turns on only the version that it showed: when the Assistant changed since, nothing changes.
- **Both** change only `publicAccess`, through `PUT /v1/assistants/{assistantID}/public-access`. When public access is already as asked, they send nothing. After a conflict or a lost answer, they read the Assistant again: they succeed only if public access moved, and otherwise say that nothing changed.

## `rotate` in detail

`rotate` writes the new private key to `enrollment-key.pem.next` first, and moves it over `enrollment-key.pem` only after the service accepted it. If the answer is lost, the `.next` file stays, and the next run stops and tells you how to find which key the service holds.
