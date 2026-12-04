---
description: "Security in plain words: how Conversations are protected, who can read them, what stays your responsibility, and the known limits."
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
| Your backend | **Yes.** It can mint a Session Token for any End User ID. An End User's privacy from your own company rests on your backend, not on Wisp Embed |
| Your Members in the Console | No. The Console never shows Conversations |
| Wisp | It has no credential that reads stored Conversations. Reading them would take a new version of the service, and allowing one is a public on-chain transaction |
| The network in front of the service | No. It sees metadata only: your site's origin, the user's IP address, sizes and timing |
| The model and dictation providers | They process the content, inside TEEs of their own. See the first limit below |
| The database operator | No. It sees the metadata, and can delete rows or put back older ones |

## What stays your responsibility

Three powers remain with you, and the code cannot remove them:

1. **Your backend can act as any of your End Users**, since it names the End User ID.
2. **Whoever holds the enrollment key or a passkey** can activate API keys and approve Members.
3. **Whoever can change an Assistant** can steer its later answers over earlier messages, because each Turn sends the current prompt with the stored history.

And your integration must follow six rules that the service cannot check, such as confirming every change on a card and rendering replies without raw HTML. They are the [integration requirements](integration-requirements.md).

## Known limits

- **Chat model providers are not verified yet.** The verified chain ends at Wisp's model router. That a chat provider runs the model in a TEE is the provider's own claim. The dictation provider is verified on every clip.
- **No choice of region.** The service runs in one region, and the providers do not publish the regions of their machines.
- **A new version of the service is visible only after the fact.** Wisp allows each version in a public transaction, but nothing announces it in advance yet.
- **A deploy stops the service for about five minutes.**

The full list, with the reasons, is under [Limits](guarantee.md#limits) in the guarantee.

## What to tell your users

Stay within the guarantee in your own interface, help pages and marketing:

- Do not write that nobody at your company can read the conversations: your backend can act as any End User.
- Do not write that every step is verified: for chat, the verified chain ends before the model provider.
- Do not name a region.
- Do not extend the guarantee to a voice feature that runs on another provider. Only the SDK's [dictation](dictation.md) has it.

## Report a problem

Report a vulnerability privately through [GitHub's private vulnerability reporting](https://github.com/ConfidentialCrabComputing/wisp-embed/security/advisories/new), not in a public issue.
