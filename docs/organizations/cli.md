---
description: "Reference of the embed-server command: every command and option, the files it keeps in .wisp-embed, and its exit codes."
sidebar_label: "Command line"
---

# Command line

The `embed-server` command does everything that needs the enrollment key, on your own machine: creating the Organization, approving keys and Members, and replacing keys. Each command also exists in the [Console](console.md).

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
| `--yes` | Do not ask for confirmation. `approve`, `link-console` and `approve-member` refuse it, since they give access |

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

## `rotate` in detail

`rotate` writes the new private key to `enrollment-key.pem.next` first, and moves it over `enrollment-key.pem` only after the service accepted it. If the answer is lost, the `.next` file stays, and the next run stops and tells you how to find which key the service holds.
