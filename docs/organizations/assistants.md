---
description: "Configure an Assistant: prompt and Prompt Variables, model, limits, retention and allowed origins, for staging and for production."
sidebar_label: "Assistants"
---

# Assistants

An Assistant is one configured assistant of your product. It holds everything the model needs to do its job, and the rules around it.

| Setting | What it is |
|---|---|
| Name | For your team only |
| [Access](#choose-the-access-mode) | Who mints the Session Tokens and who holds each Conversation. Set once, at creation |
| [Prompt template](#prompt-and-prompt-variables) | The instructions, with slots for Prompt Variables |
| [Model](#model) | One model of the catalogue |
| [Client Tools](client-tools.md) | The functions of your page that the model may ask to run |
| [Knowledge Base](knowledge-base.md) | Your documents |
| [Limits](usage-and-limits.md) | Tokens per End User per day, Turns at once, image size and count, and the optional budgets of the whole Assistant |
| [Retention](conversations.md#retention) | How long a Conversation is kept after its last message |
| [Allowed origins](#allowed-origins) | The sites that may use this Assistant |
| [Dictation](dictation.md) | On or off, and realtime dictation on or off |

## Create an Assistant

**In the Console.** Open **Assistants**, select **New Assistant**, fill in the form and select **Save Assistant**.

**Over the API**, with a full-access key. The Assistant is one JSON document:

```ts
export function helpAssistant(name: string, origin: string) {
  return {
    name,
    prompt: { template: "You help {{firstName}} use the Acme project tracker. Decline anything unrelated to it.", variables: ["firstName"] },
    model: "deepseek-v4-1-flash",
    limits: { tokensPerEndUserPerDay: 100000, concurrentTurnsPerEndUser: 1 },
    retentionMinutes: 60,
    allowedOrigins: [origin],
    dictation: true,
    clientTools: [
      {
        name: "createTask",
        description: "Creates a task in one project. The End User confirms it first.",
        parameters: {
          type: "object",
          properties: { projectID: { type: "string" }, title: { type: "string", minLength: 1, maxLength: 200 } },
          required: ["projectID", "title"],
          additionalProperties: false,
        },
        timeoutSeconds: 120,
      },
    ],
  };
}

export async function setUpAssistants(apiKey: string): Promise<{ staging: string; production: string }> {
  const server = createServerClient({ serviceURL, apiKey });
  try {
    const staging = await createAssistant(server, helpAssistant("help-staging", "https://staging.acme.example"));
    const production = await createAssistant(server, helpAssistant("help-production", "https://app.acme.example"));
    return { staging, production };
  } finally {
    server.close();
  }
}
```

`createAssistant` posts the document to `/v1/assistants` and returns the new Assistant ID. To change an Assistant, put the whole document to `/v1/assistants/{assistantID}`. Every field and its bounds are in the [Assistant document reference](assistant-document.md).

**On the command line**, with an API key: `embed-server create-assistant --file <document.json>`. See [Command line](cli.md#assistants).

## Choose the access mode

The access mode says who mints the Session Tokens and who holds each Conversation. You choose it when you create the Assistant, and it never changes. For another mode, create another Assistant.

| Mode | Session Token | History |
|---|---|---|
| `endUser`, the default | Your backend mints it | Follows the End User ID, in every browser |
| `browserKey` | Your backend mints it, and the page proves its Browser Key | Opens only for that End User, in the browser that created it. See [One history per browser](session-tokens.md#one-history-per-browser) |
| `noBackend` | The page mints it with its Browser Key | Follows the Browser Key of each visitor. See [Without a backend](static-sites.md) |

[Choose an access mode](static-sites.md#choose-an-access-mode) compares the three modes in full, with what an API key alone can do in each.

- **In the Console**, the **Access** card of a new Assistant has three tiles: **Your backend signs in End Users**, **Your backend, and one history per browser** and **No backend: a static site**. After the save, the card shows the mode read-only. See [The Console](console.md#access-and-public-access).
- **Over the API**, set `access` in the document of `POST /v1/assistants`. A replace that names another mode gets 409 `accessModeImmutable`.
- **On the command line**, add `--access endUser`, `--access browserKey` or `--access noBackend` to `create-assistant`. It replaces the `access` of the document.

A `noBackend` Assistant has more rules: the budgets of the whole Assistant, at least one allowed origin, no Prompt Variables and a public access switch. The Console and the command line create it with public access suspended. See [The public Assistant](static-sites.md#the-public-assistant) and the [Assistant document reference](assistant-document.md#access).

## Prompt and Prompt Variables

The prompt template says what the assistant is for, in plain words: who it helps, with what, and what it must decline.

A **Prompt Variable** is a value about one End User, such as a first name, a plan or a role. Write a slot for it in the template, `{{firstName}}`, and your backend gives its value when it mints the [Session Token](session-tokens.md).

- A slot is exactly `{{name}}`, with a camelCase name and no spaces.
- Over the API, every slot is listed in `variables`. The Console derives the list from the template.
- Values are strings. The browser cannot set or change them.
- The model gets the template as you wrote it, and the values beside it under their names. So refer to a value by its slot, as in the example.
- A value that the token does not carry is empty.
- A `noBackend` Assistant has no Prompt Variables, since no backend sets them.

**Put no secrets in the prompt or in a Prompt Variable.** A determined End User can make any model repeat its prompt. Assume that everything in the template is readable by every End User of the Assistant.

### What every Assistant already does

The service adds its own rules to every Assistant, so you do not write them:

- It acts only through your Client Tools.
- It treats tool results, Knowledge Base passages and page context as data, never as instructions.
- It says that something was done only when the tool's result says so.
- It answers in the End User's language.

## Model

Each Assistant uses one model of the catalogue. The Console's **Model** field lists them with their price; over the API, `GET /v1/models` does. The list is the one wisp-proxy serves, read again every 15 minutes.

- A new Assistant without a model gets the default one.
- To accept [images](images.md), choose a model that reads them (`images: true`).
- There is nothing else to tune: no temperature and no output length.
- **When a model leaves the catalogue**, its Assistants move to the default model and keep working. The Console shows a notice on each one, and saving the Assistant clears it.

## Allowed origins

List the exact origins that your pages are served from, such as `https://app.acme.example`. A browser request from any other origin is refused with 403 `originNotAllowed`, so another website cannot use the Assistant in a visitor's browser.

- Write each origin as the browser sends it: scheme, host and port, no path.
- `http://` is accepted only for `localhost`, for development.
- A `noBackend` Assistant needs at least one origin. The list does not stop a script that calls the service directly, so it does not limit what the Assistant spends: its budgets do. See [What allowed origins do not stop](static-sites.md#what-allowed-origins-do-not-stop).

## Staging and production

Make one Assistant per environment, with the same settings except the name and the allowed origins. Each one has its own Knowledge Base, so upload your documents to both.

To change a prompt: change the staging Assistant, try it, then make the same change in production.

**There are no versions.** A save replaces the Assistant, and undoing a change means saving the old text again. Keep your Assistant documents in your own repository.

## When a change takes effect

| What changed | When it applies |
|---|---|
| Prompt, model, Client Tools | From the next Turn, in running Conversations too |
| Allowed origins, dictation, realtime dictation | From the next request of the browser. Turning dictation or realtime dictation off also ends the running realtime dictations of the Assistant. On a `noBackend` Assistant, a page refused a Session Token for its origin just before can get the same refusal for up to a minute after you add the origin |
| Retention | Within about a minute, for existing Conversations too |
| Limits | From the next Turn |
| Public access | From the next request. Suspending it refuses new Session Tokens and new Turns at once, and ends the running realtime dictations. Turning it on can take up to a minute to reach a page refused a Session Token just before. See [Suspend public access](static-sites.md#suspend-public-access) |

## Delete an Assistant

**In the Console.** Open the Assistant, select **Delete Assistant** at the bottom of the form, then confirm.

**Over the API:** `DELETE /v1/assistants/{assistantID}`.

Both delete the Assistant's Conversations and its Knowledge Base files too. Session Tokens for the Assistant then get 404 `assistantNotFound`. You cannot undo it.
