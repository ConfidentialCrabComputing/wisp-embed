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

## Terms

| Term | Meaning |
|---|---|
| **Organization** | Your company's account in Wisp Embed |
| **Member** | A person of your team who signs in to the Console |
| **Console** | The web application at `https://embed.usewisp.io` where Members configure the Organization. It never shows Conversations |
| **End User** | A signed-in user of your product who talks to an Assistant. Wisp Embed knows them only by the ID your backend gives |
| **Assistant** | One configured assistant: prompt, model, Client Tools, Knowledge Base, limits, retention and allowed origins. Make one per environment |
| **Prompt Variable** | A value about one End User, such as a first name or a plan, that your backend puts into the prompt |
| **Client Tool** | A function of your page that the model may ask to run. Your code runs it, in the End User's browser |
| **Knowledge Base** | An Assistant's documents. The passages that fit a message are given to the model with it |
| **Session Token** | A credential for one End User and one Assistant, minted by your backend. It lives 15 minutes |
| **Conversation** | One thread of messages between one End User and one Assistant |
| **Turn** | One request to the model and its streamed answer |
| **Contextual Update** | Text about what the End User is doing on the page. The model reads it and does not answer it |

## Keys and who holds them

| Key | Who holds it | What it does |
|---|---|---|
| **API key** (`wek_…`) | Your backend's secret store | Mints Session Tokens and calls the API |
| **Session Token** (`wst_…`) | The End User's browser, for 15 minutes | Sends messages as that End User |
| **Enrollment key** | One trusted person or machine of your team | Proves the Organization is yours: it approves API keys and Members |
| **Recovery key** | Offline storage | Replaces a lost or stolen enrollment key |
| **Passkey** | A team member's device | Signs the everyday approvals in the Console, so the enrollment key file can stay offline |

[Create your Organization](organization.md) shows where each key comes from.
