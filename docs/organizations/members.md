---
description: "Give your team access to the Console: invite, approve and remove Members, add passkeys, and link an Organization made with the command line."
sidebar_label: "Members and passkeys"
---

# Members and passkeys

A Member is a person of your team who signs in to the Console. The service lets a Member in only when both are true:

1. They joined your Organization in the Console, by invitation.
2. The holder of the enrollment key, or of a passkey of the Organization, approved them.

Wisp cannot add a Member. The second condition is what guarantees it.

The Console's sign-in is run by Clerk, so the IDs of its accounts are called Clerk IDs: `user_…` for a person and `org_…` for an Organization in the Console.

## Invite a Member

1. On the **Members** screen, an Admin selects **Invite** and enters the person's email.
2. The invitation link opens the Wisp site, not the Console. The invited person then opens `https://embed.usewisp.io` themself and selects **Join**.
3. They see **Your access waits for approval**, with their user ID and a **Copy** button. They send that ID to you.

## Approve a Member

Approve only a user ID that a person you know sent you.

**In the Console.** On the **Members** screen, select **Approve or remove Members in the browser**, and sign with a passkey or the enrollment key file. Each Member row then has **Approve** and **Remove**.

**With the command line**, on the machine that holds the enrollment key:

```sh
npx @usewisp/embed-server@<version> approve-member <clerkUserID>
```

A new Member who holds the enrollment key file or a passkey can approve themself on the waiting screen.

## Remove a Member

Select **Remove** on their row, or run:

```sh
npx @usewisp/embed-server@<version> remove-member <clerkUserID>
```

The service refuses them from their next request. Remove them from the Organization in the Console too (**Remove from Organization**), so that they are no longer listed.

## Passkeys

A passkey lets the enrollment key file stay offline. It lives on a team member's device and signs the everyday approvals in the Console.

| A passkey signs | Only the enrollment key file does |
|---|---|
| Approving and removing Members | Adding and removing passkeys |
| Approving and rejecting API key requests | Setting the recovery key |
| Linking the Console | Replacing the enrollment key |

**Add one.** In the Console, open **Enrollment key**, then **Passkeys**, then **Add or remove passkeys**. Choose the enrollment key file once, name the passkey, and select **Add a passkey**. An Organization holds at most 10.

**Remove one** at once when its device is lost: on the same screen, or with the command line.

```sh
npx @usewisp/embed-server@<version> passkeys
npx @usewisp/embed-server@<version> remove-passkey <credentialID>
```

Two things to know:

- A synced passkey (iCloud Keychain, Google Password Manager) is as safe as the account that syncs it.
- The passkey prompt of your device does not show what is being signed: the Console page chooses it. To keep a decision away from a page that Wisp serves, use the commands.

## Link the Console to an Organization made with the command line

An Organization created in the Console is linked already. One created with `init` is not: link it once, before its first Turn. Until then, every Turn and dictation answers 403 `organizationNotLinked`.

**In the Console.** Sign in, and select **Already set up Wisp with the CLI? Link it**. Enter a name, then the Wisp Organization ID from `.wisp-embed/organization.json`, then sign with a passkey or the enrollment key file. The Console shows both IDs before it links them, and approves you as the first Member.

**With the command line.** The last step of **Link it** shows the two IDs that the command needs:

```sh
npx @usewisp/embed-server@<version> link-console <clerkOrganizationID> --member <clerkUserID>
```

The command shows both IDs and asks you to confirm. Answer yes only when both are yours.

- A new link replaces the former one, and removes the Members that the former link approved. Approve them again.
- One Organization in the Console links to one Wisp Organization. Another one gets 409 `clerkOrganizationAlreadyLinked`.
