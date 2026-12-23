---
slug: /
description: "A private AI brain for your web product: it talks to your users and acts by calling functions of your page. What it is, and where to start."
sidebar_label: "Overview"
---

# Wisp Embed

Wisp Embed adds AI to your web product without an AI project of your own. You describe what the assistant is for and which functions of your page it may call. Wisp runs the model. Your users talk to it inside your product, and it works for them by calling those functions.

## The idea

- **You do not build AI.** No model keys, no model hosting, no prompt pipeline, no vector database. Your backend gets one small route, and your frontend gets a provider and a few hooks.
- **Wisp gets no access to your systems.** No database connection, no API credentials, no webhook into your backend. The model can only ask your page to run a **Client Tool**: a function that you wrote and that you consider safe to offer. It runs in the user's browser, in the user's own session, through your own API with its usual permission checks. Your page has the last word: it can ask the user to confirm, or refuse.
- **Conversations stay private.** They are processed inside sealed hardware (TEEs) that the browser checks before it sends anything, and stored encrypted with keys that exist only inside the service. [Security overview](security.md) explains how.

## What you can build

A chat panel is the usual interface, but Wisp Embed ships no interface: you build your own, or none. It fits any feature where AI must understand a request and decide what to do next:

- an in-app assistant that answers from your help center and acts for the user;
- a command bar: "create an invoice for Acme for 300 euros";
- an "explain this" button on a report, with the open page as context;
- a form filled from free text, a photo or dictation;
- an agent with no chat at all: the user gives a goal, and the AI reaches it step by step by calling your functions.

It works for one signed-in user in their browser, one request at a time. It is not a backend batch pipeline and not a voice call agent.

## How it fits together

| Part | Where | What it does |
|---|---|---|
| **Assistant** | The Console, or the API | Holds the prompt, the model, the Client Tools, the Knowledge Base and the limits |
| **Session Token route** | Your backend | Gives the signed-in End User a short-lived token. The API key never leaves your backend. A static site has no backend: its page gets its tokens with a Browser Key |
| **SDK** | Your frontend | Sends messages, streams replies and runs Client Tools in the user's browser |

[How it works](concepts.md) explains the flow and every term.

## What is included

- [Client Tools](client-tools.md): functions of your page that the model may call, with a confirmation step for anything that changes data.
- [Knowledge Base](knowledge-base.md): your documents, searched for each message.
- [Prompt Variables](assistants.md#prompt-and-prompt-variables) and [page context](page-context.md): what the assistant knows about the user and about what they are looking at.
- [Images](images.md), [documents](documents.md) and [dictation](dictation.md).
- [Conversation history](conversations.md): list, reopen and delete, with a retention time that you set.
- [Usage and limits](usage-and-limits.md) per user and per month.
- [The Console](console.md): a web application where your team configures all of this.

## Where to start

- **New here?** Follow the [quick start](quick-start.md): from nothing to a first answer in your product.
- **A static site, without a backend?** Read [Without a backend](static-sites.md): the page gets its Session Tokens with a Browser Key, within budgets that you set for all visitors.
- **Using an AI coding agent?** Give it [agent-guide.md](agent-guide.md): one self-contained file with the rules, the code and the final checks.
- **Reviewing security?** Read the [security overview](security.md), then [the guarantee](guarantee.md) and the [integration requirements](integration-requirements.md).

Every page of this site is also served as Markdown: add `.md` to its address, and this overview is [`/index.md`](https://docs.embed.usewisp.io/index.md). The index of all pages for language models is [`/llms.txt`](https://docs.embed.usewisp.io/llms.txt), and the whole site in one file is [`/llms-full.txt`](https://docs.embed.usewisp.io/llms-full.txt).
