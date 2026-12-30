---
description: "A tour of the Console: each screen, the Copilot and its confirmations, what a Member can and cannot do, and the three waiting screens you may meet."
sidebar_label: "The Console"
---

# The Console

The Console at `https://embed.usewisp.io` is where your team configures the Organization. Everything it does is also possible over the [backend API](api.md) or the [command line](cli.md).

## Screens

| Screen | What you do there |
|---|---|
| **Assistants** | Create an Assistant and edit it: access mode, name, model, prompt template, Client Tools, limits and the budgets of the whole Assistant, retention, allowed origins, dictation and realtime dictation. The editor shows the Assistant's ID under its name, with **Copy**, and holds the Assistant's Knowledge Base. For a `noBackend` Assistant, it also holds the public access switch. See [Assistants](assistants.md), [Access and public access](#access-and-public-access) and [Knowledge Base](knowledge-base.md) |
| **API keys** | See every key with its reach, state, creator and last use. Request a key, approve a request, and revoke a key. See [API keys](api-keys.md) |
| **Usage** | The Organization's monthly limit, with this month's used and remaining tokens. A chart of the tokens or estimated cost per hour, day, week or month, and a table of the tokens, cached input, dictated seconds and estimated cost per Assistant and model. When some calls ended without a usage report, the screen says how many calls the service estimated. Hours, days and weeks cover a chosen month; months cover a chosen year. For each Assistant with a budget of tokens or of concurrent Turns, a table of what all its End Users used this UTC day and month, and the Turns that run now. In **Show**, type a usage group's exact ID and press Enter to see the same for that group, and to change its own limit. **Show** also opens the **Usage group settings**: the default limit and whether a usage group is required. See [Usage and limits](usage-and-limits.md) and [Limit usage groups](usage-and-limits.md#limit-usage-groups) |
| **Members** | Invite people, approve them, and remove them. See [Members and passkeys](members.md) |
| **Enrollment key** | Add or remove passkeys, set the recovery key, and replace the enrollment key. See [Lost or leaked keys](key-recovery.md) |

## Access and public access

The **Access** card of a new Assistant has three tiles, one for each [access mode](assistants.md#choose-the-access-mode):

| Tile | Mode |
|---|---|
| **Your backend signs in End Users** | `endUser`: your backend mints each Session Token, and history follows the End User ID |
| **Your backend, and one history per browser** | `browserKey`: your backend mints the tokens, and a Conversation opens only in the browser whose key created it. See [One history per browser](session-tokens.md#one-history-per-browser) |
| **No backend: a static site** | `noBackend`: the page mints its tokens with its Browser Key, and anyone on an allowed origin can start Turns within the budgets. See [Without a backend](static-sites.md) |

Under the selected tile, the card says what the mode means for history. After the save, the card shows the mode read-only, with **Set when the Assistant was created. It cannot change.**

The Console creates a `noBackend` Assistant with public access suspended. Its editor then shows:

- **The public access switch**: the state of public access, with **Turn on public access** or **Suspend public access**. Each asks for a confirmation. Save or discard your changes before you turn access on: the Console turns on only the version that you reviewed, and says so when the Assistant changed since.
- **Integration settings**: the service URL and the Assistant ID, each with **Copy**, the allowed origins, and the code that creates the client, with **Copy**.

While public access is suspended, no page gets a new Session Token or starts a Turn. Conversations stay, and a running Turn can still be stopped. See [Suspend public access](static-sites.md#suspend-public-access).

## Good to know

- **A saved change applies at once.** The next Turn uses the saved Assistant, in running Conversations too. There are no versions and no undo. The editor saves only over the version it opened: if someone saved the Assistant since, it says so, keeps your changes, and a second **Save** replaces the newer version.
- **The Console never shows Conversations.** No Member can read what End Users write.
- **It does not delete an Assistant.** Use the API: `DELETE /v1/assistants/{assistantID}`.
- **Every approved Member has the same rights.** Only the right to invite and remove people differs: it belongs to the Admins of the Organization.

## The Console Copilot

The **Copilot** card at the bottom of the sidebar, or `⌘J` (`Ctrl J` on Windows and Linux), opens a chat with an assistant of Wisp in a column next to the page. Under each answer, it suggests what to ask next; when you open another page, it suggests questions for that page. While it is open, the sidebar shows icons only; on a screen of 800 pixels or wider, the button next to the logo widens or narrows the sidebar at any time. On a screen narrower than 800 pixels, the Copilot opens over the page instead, and closes with its close button, `⌘J` or Esc. It reads your Assistants, your API keys (never a secret) and this month's usage, and opens pages for you. Ask it to create an Assistant, or to change one: describe your product or paste a schema, and it writes the prompt and the Client Tools.

The Copilot never saves by itself:

- Each change comes as a card in the chat. The card starts with the list of the fields that change, then shows each field before and after it. A character that you cannot see, such as a zero-width space, shows as its code, for example `[U+200B]`. Read the card, then select **Accept** or **Refuse**. Nothing is saved before **Accept**.
- A card acts once. The card then says the result: saved, refused, or not saved and why.
- If the Assistant changed after the card was made, **Accept** saves nothing and says so. Ask the Copilot again.
- While the editor has unsaved changes, **Accept** saves nothing and says so. Save or discard your changes, then select **Accept** again.
- The Copilot cannot delete anything, and cannot touch API keys, Members, the enrollment key or the Knowledge Base.

Its tools run in your browser with your own rights, so it reads and changes only what you can. What you write and what its tools read go into a Conversation of Wisp's own Organization, and to the model through wisp-proxy, like any Conversation. See [the guarantee](guarantee.md#the-console-copilot).

## What a Member cannot do

A Member configures. A Member cannot:

- mint Session Tokens for the Organization's Assistants, or list or delete an End User's Conversations: only an API key does that;
- activate an API key or approve a Member alone: that takes the enrollment key or a passkey of the Organization.

## Waiting screens

| Screen | Why | What to do |
|---|---|---|
| **Wisp has not approved this Organization yet** | Your request waits for Wisp | Wait. See [Get Wisp's approval](organization.md#get-wisps-approval) |
| **Your access waits for approval** | You joined the Organization, and nobody approved you yet | Send the user ID that the screen shows to the holder of the enrollment key or of a passkey. See [Approve a Member](members.md#approve-a-member) |
| **Set up Wisp for** your Organization | The Console is not linked to a Wisp Organization | Create one with **Continue setup**, or select **Link it** for an Organization made with the command line. See [Members and passkeys](members.md#link-the-console-to-an-organization-made-with-the-command-line) |

**Check again** on each screen tries again.
