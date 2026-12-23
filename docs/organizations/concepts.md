---
description: "The flow of one message from your page to the model and back, and the meaning of every term and every key."
sidebar_label: "How it works"
---

# How it works

## The flow of one message

```text
        your team                 your backend                  your page
            │                          │                            │
    configures Assistants      mints Session Tokens         sends messages,
     (Console or API)            (with the API key)         runs Client Tools
            │                          │                            │
            └──────────────────►  Wisp Embed  ◄─────────────────────┘
                                 (runs the model)
```

1. **Your team configures an Assistant**: its prompt, model, Client Tools, Knowledge Base and limits. This happens once, in the Console or over the API.
2. **A user opens your page.** The page asks your backend for a Session Token. Your backend knows who is signed in, and mints a token for that user with its API key.
3. **The page sends the user's message** to Wisp Embed with the token. Before the first request, the SDK checks that it talks to the real service.
4. **The model answers.** It streams text, or it asks the page to run Client Tools. The page runs them and sends back the results, and the model goes on until it has an answer.
5. **The Conversation is stored** encrypted, for the retention time that you set.

Wisp Embed never calls your backend or your database. Everything it learns comes from the prompt, the Knowledge Base, the user's messages and the results of the Client Tools that your page ran.

## A page without a backend

A static site, such as a dapp, has no backend to mint Session Tokens. It uses a public Assistant instead:

```text
        your team                                            your page
            │                                                    │
    configures a public                               keeps a Browser Key, mints
   Assistant (noBackend)                              its own Session Token, sends
            │                                         messages, runs Client Tools
            └──────────────────►  Wisp Embed  ◄──────────────────┘
                                 (runs the model)
```

1. **Your team configures an Assistant in `noBackend` mode**, with allowed origins and caps that every visitor shares, and turns public access on.
2. **A visitor opens your page.** The SDK makes a Browser Key, or finds the one it kept in this browser, and mints a Session Token with it through the public route. No API key takes part.
3. **The rest is the same flow**, with one difference: the service knows the End User only by their Browser Key. Another browser, or cleared site data, is another End User with an empty history.

[Without a backend](static-sites.md) is the full guide. [Choose an access mode](static-sites.md#choose-an-access-mode) compares the three access modes.

## Terms

| Term | Meaning |
|---|---|
| **Organization** | Your company's account in Wisp Embed |
| **Member** | A person of your team who signs in to the Console |
| **Console** | The web application at `https://embed.usewisp.io` where Members configure the Organization. It never shows Conversations |
| **End User** | A person who talks to an Assistant. Wisp Embed knows them only by an ID: the one your backend gives for a person signed in to your product, or, without a backend, one derived from their Browser Key |
| **Assistant** | One configured assistant: prompt, model, Client Tools, Knowledge Base, limits, retention and allowed origins. Make one per environment |
| **Access mode** | How an Assistant knows its End Users, chosen at creation and never changed: `endUser` (your backend names them), `browserKey` (your backend names them, and each Conversation also belongs to the browser that created it) or `noBackend` (no backend: each Browser Key is an End User) |
| **Public Assistant** | An Assistant in `noBackend` mode. Any visitor of its allowed origins can use it without signing in, within caps that every visitor shares. You can suspend its public access at any time |
| **Prompt Variable** | A value about one End User, such as a first name or a plan, that your backend puts into the prompt |
| **Client Tool** | A function of your page that the model may ask to run. Your code runs it, in the End User's browser |
| **Knowledge Base** | An Assistant's documents. The passages that fit a message are given to the model with it |
| **Session Token** | A credential for one End User and one Assistant, minted by your backend, or, for a public Assistant, through the public route with the page's Browser Key. It lives 15 minutes |
| **Browser Key** | A signing key that the SDK makes and keeps in the browser, for your page's origin, the service and one Assistant. It selects the End User's history in the `browserKey` and `noBackend` modes. It proves a browser profile, not a person or a wallet |
| **Conversation** | One thread of messages between one End User and one Assistant |
| **Turn** | One request to the model and its streamed answer |
| **Contextual Update** | Text about what the End User is doing on the page. The model reads it and does not answer it |

## Keys and who holds them

| Key | Who holds it | What it does |
|---|---|---|
| **API key** (`wek_…`) | Your backend's secret store | Mints Session Tokens and calls the API |
| **Session Token** (`wst_…`) | The End User's browser, for 15 minutes | Sends messages as that End User |
| **Browser Key** | The End User's browser, in IndexedDB for your page's origin, until the browser clears it | Mints the Session Tokens of a public Assistant, and opens the Conversations of this browser in the `browserKey` and `noBackend` modes. Every script of your origin can use it |
| **Enrollment key** | One trusted person or machine of your team | Proves the Organization is yours: it approves API keys and Members |
| **Recovery key** | Offline storage | Replaces a lost or stolen enrollment key |
| **Passkey** | A team member's device | Signs the everyday approvals in the Console, so the enrollment key file can stay offline |

[Create your Organization](organization.md) shows where each key comes from.
