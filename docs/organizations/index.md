---
slug: /
description: "An AI assistant panel for your web product: what it is, and where to start as an AI agent, a developer or a security reviewer."
sidebar_label: "Overview"
---

# Wisp Embed

Wisp Embed puts an AI assistant panel inside your web product. The browser checks the service's TEE attestation before it sends anything, the service checks wisp-proxy's before calling a model, and every Conversation is stored encrypted with keys that exist only inside the service. What that covers, and what it does not, is in [the guarantee](guarantee.md).

## Using an AI coding agent?

Give it **[agent-guide.md](agent-guide.md)**. It is one self-contained file written for an agent: what to ask you, the security rules it must follow, the full backend and React code, the API reference, and the checks it runs before saying it is done.

Every page of this site is also served as Markdown: add `.md` to its address, and this overview is [`/index.md`](https://docs.embed.usewisp.io/index.md). The index of all pages for language models is [`/llms.txt`](https://docs.embed.usewisp.io/llms.txt), and the whole site in one file is [`/llms-full.txt`](https://docs.embed.usewisp.io/llms-full.txt).

## Integrating by hand?

Follow the [quick start](quick-start.md): create the Organization with `init`, configure a staging and a production Assistant, mint Session Tokens on the backend and connect the React SDK.

## Reviewing security?

Read [the guarantee](guarantee.md) for who processes a Conversation, how to check what runs, what is stored in the clear and the accepted limits, then [the integration requirements](integration-requirements.md): the six things your integration must do for the guarantee to hold, none of which the service can check.
