---
description: "Start your Organization alone with a passkey, or hold your own key files and get Wisp's approval, in the Console or with one command."
sidebar_label: "Create your Organization"
---

# Create your Organization

There are two ways in. The processing is the same for both: every Conversation goes through the TEE.

| | Start alone | Hold your own key files |
|---|---|---|
| For | A shop, a small site, a first try | A clinic, a law firm, a company whose auditor asks |
| What proves that it is yours | A passkey: your fingerprint, your face or the code of your device | Two files that you store |
| Wisp's approval | None | A person at Wisp approves it |
| Monthly limit | Small, until Wisp raises it | Set by Wisp at the approval |

You can start alone and take your own keys later. Nothing starts again.

## Start alone

The Console offers it where Wisp has turned it on.

1. Sign in at `https://embed.usewisp.io`, or press **Connect to Wisp** in your WooCommerce shop.
2. Write the name of your company and press **Start**, or **Set up my shop** when you come from the shop.
3. Confirm with your fingerprint, your face or the code of your device.

The Organization works at once. You are its first Member. It has no API key: request one on the **API keys** screen when a backend needs it, and approve it with the passkey.

- One person can start 3 Organizations this way.
- **Ask for more**, on the **Sites** and the **Usage** screens, asks Wisp for a higher limit.
- **Enrollment key** in the Console shows **Your key**. **Take them**, on that page, gives you the two key files below. Your passkey signs the change. From then on the files, and no longer the passkey, prove who owns the Organization, and the passkey keeps signing everyday approvals.
- When the passkey is on one device only and that device is lost, your Assistants go on working and Members still open the Console, but nobody can approve a new Member, key or shop. Wisp cannot give the access back. The page says so while your passkey is not synced: take your own keys, or use a passkey that your phone or password manager syncs.

## Hold your own key files

Creating an Organization makes three secrets on your side, then asks Wisp to approve the request.

| Secret | What it is for | Where to keep it |
|---|---|---|
| **Enrollment key** (`enrollment-key.pem`) | Proves the Organization is yours. It approves API keys and Members, and links the Console | With one trusted person or on one trusted machine. Never in a repository, a backend or a browser bundle |
| **Recovery key** | Replaces the enrollment key when that key is lost or stolen | Offline, away from the enrollment key |
| **First API key** (`wek_…`) | Your backend's credential. It reaches every Assistant | Your backend's secret store |

Wisp never receives a private key or the API key, and cannot change them.

Choose one of two ways. Both give the same result, and the key files of one work in the other.

### In the Console

The fastest way. The keys are made in your browser.

1. Open `https://embed.usewisp.io` and sign up.
2. Select **Create an Organization**. Where the Console offers to start alone, select **I would rather hold my own key files**. Enter a name.
3. On **Save your keys**, download `enrollment-key.pem` and `recovery-key.pem`, and tick **I saved both files**. Nothing is sent before that.
4. Optional: **Add a passkey**. It will sign everyday approvals in the Console, so that you do not load the key file each time. See [Members and passkeys](members.md#passkeys).
5. The last step shows the Organization ID and the API key. The API key is shown once: copy it to your backend's secret store.

The Console links itself to the new Organization and approves you as its first Member, so there is nothing else to set up.

### With the command line

One command, on a trusted machine of your team. The keys are made on that machine.

```sh
npx @usewisp/embed-server@<version> init --name "Acme"
```

`<version>` is the exact version of `@usewisp/embed-server` that your backend installs. Pin it, so that the command does not change without your decision.

1. The command prints the recovery private key once and asks you to confirm that you stored it offline. `--recovery-out <file>` writes it to a file instead.
2. It writes the folder `.wisp-embed` with `enrollment-key.pem`, `recovery-key.pub`, `organization.json` and `api-key`.
3. It stops. It does not wait for Wisp's approval.

Then copy `.wisp-embed/api-key` to your backend's secret store, and keep `.wisp-embed` out of the repository.

If the network fails while the command runs, run the same command again in the same folder: it sends the same keys and gets the same Organization.

To use the Console with an Organization created this way, link it: see [Members and passkeys](members.md#link-the-console-to-an-organization-made-with-the-command-line). Every command is in the [command-line reference](cli.md).

### Get Wisp's approval

Wisp must approve the new Organization before it works. Wisp reviews the request, sets your monthly token limit and approves it. You only wait.

- Until then, the API key and the Console answer 403 `organizationPendingApproval`.
- After the approval, the API key works with no action from you.

## Next

- [Create an Assistant](assistants.md).
- [Invite your team](members.md).
- Know what to do [when a key is lost or leaked](key-recovery.md), before it happens.
