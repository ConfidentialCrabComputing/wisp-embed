---
description: "Security in plain words: how Conversations are protected, who can read them, and what you control."
sidebar_label: "Security overview"
---

# Security overview

This page is the short version. [The guarantee](guarantee.md) is the full one, written for a security review: every party, every check and every limit.

## How Conversations are protected

- **Sealed hardware.** Conversations are processed only inside TEEs: machines whose code is measured and signed by the CPU, so that anyone can check what runs there.
- **The browser checks first.** Before it sends anything, the SDK verifies that it talks to the real service, running the published code. It checks again regularly. When the check fails, the SDK stops and sends nothing.
- **Encrypted storage.** Everything an End User writes is encrypted inside the service before it is stored, with keys that exist only inside it. The database holds ciphertext and a little metadata, such as IDs, dates and sizes.
- **No content in logs.** A log line holds a route class, a status, a duration and an outcome code.
- **No access to your systems.** The service calls none of your systems. It acts only through the [Client Tools](client-tools.md) that your own page runs.

## Who can read a Conversation

| Who | Can they read it? |
|---|---|
| The End User | Yes |
| Your backend | Yes, in `endUser` mode. It issues the Session Tokens, so it can act as any End User. Privacy inside your own company is your policy. The other access modes are below |
| Scripts on your page | Yes. Any script on your page acts as the End User. With a Browser Key, every script of your origin can also use the stored key later and read the Conversations of earlier visits |
| Your Members in the Console | No. The Console never shows Conversations |
| Wisp | It has no credential that reads stored Conversations |
| The network in front of the service | No. It sees metadata only: your site's origin, the user's IP address, sizes and timing |
| The model and dictation providers | They process the content to produce the answer. [The guarantee](guarantee.md) describes this path |
| The database operator | No. It sees ciphertext and the metadata |

### In each access mode

Each Assistant has an [access mode](guarantee.md#access-modes), set when you create it.

| Access mode | Where the End User reads their history | Your backend | Another person on the same browser profile |
|---|---|---|---|
| `endUser` | On every device where your backend signs them in | Can act as any End User and read their history | Reads it only when your backend signs them in as that End User |
| `browserKey` | Only in the browser that created each Conversation | Can act as any End User, but opens no Conversation created in another browser | Reads it when your backend signs them in as that End User |
| `noBackend` | Only in the browser profile that holds the Browser Key | Takes no part. An API key sees only the metadata of an End User whose exact `bk_…` ID it knows | Reads it |

A Browser Key proves a browser profile, not a person. A wallet scope keeps each wallet's history apart in one browser, but it does not prove that the visitor owns the wallet.

## What you control

Three things are in your hands:

1. **Who the End User is.** Your backend issues the Session Tokens, so it names the End User. Without a backend, each Browser Key is an End User.
2. **Your keys.** The holder of the enrollment key or of a passkey activates API keys and approves Members.
3. **Your Assistants.** Whoever edits an Assistant decides how it answers from then on, in open Conversations too.

Your integration also follows six rules on your side, such as confirming every change on a card and rendering replies without raw HTML. They are the [integration requirements](integration-requirements.md).

## What to tell your users

In your own interface, help pages and marketing, promise your End Users only what [the guarantee](guarantee.md) says. With a Browser Key, also tell them:

- **A shared browser profile shares the history.** Whoever uses the same browser profile reads its Conversations, in `browserKey` mode when your backend signs them in as that End User. On a shared computer, an End User uses a profile of their own, or deletes their Conversations before they leave.
- **A lost key loses the history.** Cleared site data, another browser or profile, and a browser that clears the storage on its own start an empty history. Safari does this after seven days of browser use without a visit to your site. Nobody can recover the old history. It stays sealed until the retention time or an erasure deletes it.
- **A wallet does not protect its history.** On a dapp, anyone who uses the same browser profile can select any address and read the history of that wallet.

[Without a backend](static-sites.md#the-browser-key) has the details.

## Report a problem

Report a vulnerability privately through [GitHub's private vulnerability reporting](https://github.com/ConfidentialCrabComputing/wisp-embed/security/advisories/new), not in a public issue.
