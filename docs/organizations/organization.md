---
description: "Create your Organization in the Console or with one command, get Wisp's approval, and store each key in the right place."
sidebar_label: "Create your Organization"
---

# Create your Organization

Creating an Organization makes three secrets on your side, then asks Wisp to approve the request.

| Secret | What it is for | Where to keep it |
|---|---|---|
| **Enrollment key** (`enrollment-key.pem`) | Proves the Organization is yours. It approves API keys and Members, and links the Console | With one trusted person or on one trusted machine. Never in a repository, a backend or a browser bundle |
| **Recovery key** | Replaces the enrollment key when that key is lost or stolen | Offline, away from the enrollment key |
| **First API key** (`wek_…`) | Your backend's credential. It reaches every Assistant | Your backend's secret store |

Wisp never receives a private key or the API key, and cannot change them.

Choose one of two ways. Both give the same result, and the key files of one work in the other.

## In the Console

The fastest way. The keys are made in your browser.

1. Open `https://embed.usewisp.io` and sign up.
2. Select **Create an Organization** and enter a name.
3. On **Save your keys**, download `enrollment-key.pem` and `recovery-key.pem`, and tick **I saved both files**. Nothing is sent before that.
4. Optional: **Add a passkey**. It will sign everyday approvals in the Console, so that you do not load the key file each time. See [Members and passkeys](members.md#passkeys).
5. The last step shows the Organization ID, the fingerprint of the enrollment key and the API key. The API key is shown once: copy it to your backend's secret store.

The Console links itself to the new Organization and approves you as its first Member, so there is nothing else to set up.

**What you trust.** Wisp serves the Console page, so whoever deploys it could change the code that makes your keys. The code is open source. A team that does not want to trust a served page uses the command line.

## With the command line

One command, on a trusted machine of your team. The keys are made on that machine.

```sh
npx @usewisp/embed-server@<version> init --name "Acme"
```

`<version>` is the exact version of `@usewisp/embed-server` that your backend installs. Pin it, so that the command does not change without your decision.

1. The command prints the recovery private key once and asks you to confirm that you stored it offline. `--recovery-out <file>` writes it to a file instead.
2. It writes the folder `.wisp-embed` with `enrollment-key.pem`, `recovery-key.pub`, `organization.json` and `api-key`.
3. It prints the fingerprint of the enrollment key and stops. It does not wait for Wisp.

Then copy `.wisp-embed/api-key` to your backend's secret store, and keep `.wisp-embed` out of the repository.

If the network fails while the command runs, run the same command again in the same folder: it sends the same keys and gets the same Organization.

To use the Console with an Organization created this way, link it: see [Members and passkeys](members.md#link-the-console-to-an-organization-made-with-the-command-line). Every command is in the [command-line reference](cli.md).

## Get Wisp's approval

**Send the fingerprint to Wisp** over a channel that you already trust. Wisp compares it with the fingerprint of your request, sets your monthly token limit, and approves the request.

- Until then, the API key and the Console answer 403 `organizationPendingApproval`.
- After the approval, the API key works with no action from you.
- Wisp deletes a request that it does not approve within 30 days.

## Next

- [Create an Assistant](assistants.md).
- [Invite your team](members.md).
- Know what to do [when a key is lost or leaked](key-recovery.md), before it happens.
