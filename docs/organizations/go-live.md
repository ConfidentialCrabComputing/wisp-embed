---
description: "The checklist before production: keys, Assistants, the security rules your integration must follow, privacy, and what your interface must handle."
sidebar_label: "Go-live checklist"
---

# Go-live checklist

Go through this list before real users reach the Assistant. Each line links to its guide.

## Keys

- [ ] The API key is in the backend's secret store, and in no frontend code, bundle, log or repository. [API keys](api-keys.md)
- [ ] The enrollment key is with one trusted person or machine, and the recovery key is offline, away from it. [Create your Organization](organization.md)
- [ ] The production backend uses a key restricted to the production Assistant. [Reach](api-keys.md#reach)
- [ ] Your team knows what to do when a key leaks. [Lost or leaked keys](key-recovery.md)
- [ ] Every Member in the Console is a person you know. [Members](members.md)

## Assistants

- [ ] Staging and production use different Assistants. [Staging and production](assistants.md#staging-and-production)
- [ ] The production Assistant allows only your production origins. [Allowed origins](assistants.md#allowed-origins)
- [ ] The Assistant documents are in your repository, since there are no versions.
- [ ] The prompt and the Prompt Variables hold nothing that an End User may not read.
- [ ] The production Knowledge Base has the files, all **Indexed**. [Knowledge Base](knowledge-base.md)
- [ ] The daily limit per End User fits your monthly limit. [Usage and limits](usage-and-limits.md)

## Security rules

The service cannot check these. Read the [integration requirements](integration-requirements.md) once in full.

- [ ] The End User ID and the Prompt Variables come from the backend's session, never from the browser. [Session Tokens](session-tokens.md#the-rules)
- [ ] Every Client Tool that changes something shows a confirmation card with the real arguments. [Client Tools](client-tools.md#3-follow-the-rules)
- [ ] Every Client Tool calls your own API as the End User, and returns only what the model needs.
- [ ] No read-only Client Tool sends its arguments to a third party.
- [ ] Replies are shown as text, or as Markdown without raw HTML and without outside images. [Render replies safely](react.md#render-replies-safely)
- [ ] The pages that host the panel load only scripts that you trust.
- [ ] No `verification` prop in production code.
- [ ] With a backend, the provider has `endUserKey={endUserID}` or `key={endUserID}`.

## Browser Key modes

For an Assistant in `browserKey` or `noBackend` mode. See [Choose an access mode](static-sites.md#choose-an-access-mode).

- [ ] The page uses `@usewisp/embed-sdk` or `@usewisp/embed-react` 0.5.0 or later, with `@usewisp/embed-protocol` 0.5.0 or later. Any `@usewisp/embed-server` that you use is 0.5.0 or later too. [Supported versions](session-tokens.md#supported-versions)
- [ ] The pages on the allowed origins load no third-party script. Every script of the origin can use the stored Browser Key and read its history. [The Browser Key](static-sites.md#the-browser-key)
- [ ] `browserKey`: the page creates its client with `getSessionToken` and `browserKey: true`. [One history per browser](session-tokens.md#one-history-per-browser)
- [ ] `noBackend`: `tokensPerDay`, `tokensPerMonth` and `concurrentTurns` fit what you accept to pay for all visitors together, and so do the attachment and dictation budgets, if the Assistant takes attachments or dictation. [Shared budgets](static-sites.md#shared-budgets)
- [ ] `noBackend`: the allowed origins are only your production origins, and your team knows that they do not stop a script that calls the service directly. [What allowed origins do not stop](static-sites.md#what-allowed-origins-do-not-stop)
- [ ] `noBackend`: the prompt, the Knowledge Base and the Client Tools hold nothing that a visitor may not read. [The public Assistant](static-sites.md#the-public-assistant)
- [ ] `noBackend`: your team knows who suspends public access, and how: in the Console, or with `embed-server suspend-assistant`. [Suspend public access](static-sites.md#suspend-public-access)

## Privacy

- [ ] Each Assistant has the retention you decided on, and the panel deletes the Conversation on close if you want nothing kept. [Retention](conversations.md#retention)
- [ ] Account deletion in your product also erases the user's Conversations. [Erase an End User](conversations.md#erase-an-end-user-from-your-backend)
- [ ] Your own copy about privacy claims no more than [the guarantee](security.md#what-to-tell-your-users) does.

## Interface

- [ ] `attestation_failed` shows a stop message with a reload, and nothing else. [Statuses](statuses-and-errors.md#statuses)
- [ ] `limit` and `unavailable` say what happened and disable Send until `retryAt`.
- [ ] A failed Turn shows a message and lets the user send again.
- [ ] A dictated transcript goes to the input for the user to read, not straight to the model. [Dictation](dictation.md)
