---
description: "How API keys work: full and restricted reach, requesting a key in the Console and approving it, creating keys from your backend, and revoking them."
sidebar_label: "API keys"
---

# API keys

An API key (`wek_…`) is your backend's credential. It mints Session Tokens and calls the [backend API](api.md). It never goes into frontend code.

A key is shown once, when it is created. The service keeps no copy of it, so a lost key cannot be shown again: create a new one.

## Reach

| Reach | What the key can do |
|---|---|
| **Every Assistant** (full access) | Everything: create Assistants, create and revoke keys, and all that a restricted key does |
| **Some Assistants** (restricted) | For its Assistants only: mint Session Tokens, read, save and delete the Assistant, manage its Knowledge Base, read usage, and erase End User Conversations. It cannot create Assistants or manage keys |

A good default: a restricted key per environment, so the staging backend cannot touch the production Assistant.

## Get a key

**The first key** comes with the Organization: see [Create your Organization](organization.md). It has full access.

**From your backend**, with a full-access key:

```ts
export async function createRestrictedKey(server: ServerClient, name: string, assistantIDs: string[]): Promise<{ keyID: string; key: string }> {
  return call<{ keyID: string; key: string }>(server, { method: "POST", path: "/v1/api-keys", body: { name, assistantIDs } }, 201);
}
```

Leave `assistantIDs` out for a full-access key. `call` is the small helper of the [backend API](api.md#calling-the-api) page.

**From the Console**, in two steps, because a Member alone cannot make a working key:

1. A Member opens **API keys**, selects **Request key**, and gives a name and a reach. The request is pending: it has no secret yet, and it expires after 24 hours.
2. The holder of the enrollment key, or of a passkey, approves it. Only then does the secret exist.

## Approve a requested key

**Check the requester first.** Approve only a key that a person you know asked for, and give the secret only to that person.

**In the Console.** On **API keys**, select **Approve** on the pending key. The dialog shows the name, the reach, the requester and the date. Sign with a passkey or the enrollment key file, and the Console shows the secret once.

**With the command line**, on the machine that holds the enrollment key, with the key ID that the Console shows:

```sh
npx @usewisp/embed-server@<version> approve <keyID> --out <file>
```

The command shows the same details, asks you to confirm, and writes the secret to `<file>`. This way the secret never passes through a page that Wisp serves.

To refuse a request, select **Cancel request** in the Console, or run `reject <keyID>`.

## List and revoke

The **API keys** screen lists every key with its reach, state, creator (`Backend` or the Member who requested it), creation date and last use. **Revoke** stops a key from its next request.

Over the API: `GET /v1/api-keys` and `DELETE /v1/api-keys/{keyID}`, with a full-access key.

The service refuses to revoke your last full-access key (409 `lastFullAccessKey`), so that you cannot lock yourself out. Create another one first.

## Replace a key on a schedule

Create the new key, deploy it to your backend, then revoke the old one. Nothing else changes.

**If a key leaked**, do not stop at revoking it: see [Lost or leaked keys](key-recovery.md).
