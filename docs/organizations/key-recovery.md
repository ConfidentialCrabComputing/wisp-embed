---
description: "What to do when an API key leaks, when the enrollment key is lost or stolen, or when a passkey's device is lost: the exact steps, in order."
sidebar_label: "Lost or leaked keys"
---

# Lost or leaked keys

Find your case in the table, then follow its section.

| What happened | What to do |
|---|---|
| A restricted API key leaked | [Revoke it](#a-restricted-api-key-leaked) |
| A full-access API key leaked | [Rotate and revoke every key](#a-full-access-api-key-leaked) |
| The enrollment key is lost or stolen | [Rotate with the recovery key](#the-enrollment-key-is-lost-or-stolen) |
| A passkey's device is lost | [Remove the passkey](members.md#passkeys) |
| The enrollment key and the recovery key are both lost | Nothing can save the Organization. [Create a new one](organization.md) |

A Session Token that was minted with a leaked key still works for up to 15 minutes after you revoke the key.

## A restricted API key leaked

A restricted key cannot create other keys, so revoking it is enough: **Revoke** on the **API keys** screen, or `DELETE /v1/api-keys/{keyID}`. Then check its Assistants and their Knowledge Bases, which the key could change.

## A full-access API key leaked

A full-access key can create other keys, so revoke them all in one step. On the machine that holds the enrollment key:

```sh
npx @usewisp/embed-server@<version> rotate --revoke-all
```

This replaces the enrollment key with a new one and revokes every API key, pending requests included. In the Console, the same is **Enrollment key**, **Replace the enrollment key**, with the option to revoke every API key.

Then [get a new API key](#get-a-new-api-key-after-a-rotation), and create your restricted keys again.

## The enrollment key is lost or stolen

Use the recovery key. With the recovery private key in `<file>`:

```sh
npx @usewisp/embed-server@<version> rotate --recovery-private-key <file> --revoke-all
```

Then undo what a thief may have approved:

1. [Get a new API key](#get-a-new-api-key-after-a-rotation).
2. Link the Console again with the new key: see [Members and passkeys](members.md#link-the-console-to-an-organization-made-with-the-command-line). This removes every approved Member except you.
3. Approve your other Members again.
4. Add your passkeys again. This rotation removes them all.

If you still hold the enrollment key and only the recovery key is lost, nothing replaces it: a recovery key that is set can only be replaced by itself. Guard the enrollment key, because losing it too means a new Organization.

## Get a new API key after a rotation

**In the Console.** A Member requests a key, and you approve it with the new enrollment key file: see [API keys](api-keys.md#approve-a-requested-key). Check that the **API keys** screen lists no key that you do not know.

**In code.** `enroll` gets a full-access key, signed by the enrollment key. Run it on the trusted machine that holds the key file, not in your deployed backend:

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

The whole file, with its helpers `expectStatus` and `revokeLostKeys`, is `packages/server/examples/quickStartBackend.ts` in the repository.

- **Save the key at once.** `save` writes the key to your secret store. Then run `checkOnlyKey`, and use the key only once the check has passed.
- **What the check proves.** Right after a rotation that revoked every key, the Organization should hold your new key and nothing else. `checkOnlyKey` returns the keys that Members requested in the Console: confirm with your team that they asked for them. A key that nobody of yours requested means someone else holds the enrollment key: do not use that Organization.
- **If the check fails on a network error**, run it again with the saved key. Do not enroll again.
- **If the answer to `enroll` is lost**, the service may have created a key that you never saw. The thrown `EnrollmentFailed` carries a `requestID`: keep it, enroll again, and pass it to `checkOnlyKey` in `lostRequestIDs`, which revokes the lost key.

## An Organization without a recovery key

Every Organization created in the Console or with `init` has a recovery key. An older one, which Wisp created from a public key that you sent, has none. Set it right after your first enrollment:

```sh
npx @usewisp/embed-server@<version> recovery-key
```

In the Console: **Enrollment key**, **Set the recovery key**.

- The command prints the recovery private key once, or writes it to a new file with `--out <file>`. Keep it offline, away from the enrollment key.
- Without a recovery key, whoever steals the enrollment key can set their own first.
- If the command fails with `recoveryKeyLocked` right after your first enrollment, someone else set a recovery key. Do not use that Organization; ask for a new one.
- On such an Organization, also run `checkOnlyKey` right after the first enrollment, before you create any other key.
